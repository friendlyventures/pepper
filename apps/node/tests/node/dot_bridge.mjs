// Local-only HTTPS ingress and webhook receiver. Replace fetch before loading
// the real gateway. Even a malformed callback cannot leave this process.
import {createHmac, randomBytes} from 'node:crypto';
import {createServer} from 'node:https';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const gatewayModule = name => import(pathToFileURL(join(process.argv[3], name)).href);
const {database} = await gatewayModule('testdb.mjs');
const path = name => join(process.argv[2], name);
const mark = (name, value = '') => writeFileSync(path(name), value, {mode: 0o600});
function check(value, step) {
  if (!value) {
    console.error('Bridge acceptance failed at', step);
    process.exit(1);
  }
}

const subscriptions = ['pepper.owner_dm', 'pepper.group_message'].map(name => ({
  name, callback: 'https://connectors.api.openai.com/webhook/mcp-events/' + name,
  signingKey: randomBytes(32),
}));
const env = {
  DB: database(),
  BRIDGE_KEY: randomBytes(32).toString('base64'),
  BRIDGE_OWNER_EMAIL: 'owner@example.invalid',
  BRIDGE_WORKER_TOKEN: process.env.BRIDGE_WORKER_TOKEN,
};
let first, messageId;
const groupMessages = [];
const photo = {file_id:'fixture',download_url:'https://files.oaiusercontent.com/test.png'};
globalThis.fetch = async (url, options) => {
  if (url === photo.download_url) {
    return new Response(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'));
  }
  const sub = subscriptions.find(s => s.callback === url);
  check(sub && options.method === 'POST', 'callback destination');
  const h = new Headers(options.headers);
  const id = h.get('webhook-id');
  const timestamp = h.get('webhook-timestamp');
  const mac = createHmac('sha256', sub.signingKey)
    .update(id + '.' + timestamp + '.' + options.body).digest('base64');
  check(Math.abs(timestamp * 1000 - Date.now()) < 10000 &&
    h.get('webhook-signature') === 'v1,' + mac, 'webhook signature');
  const payload = JSON.parse(options.body);
  if (payload.type === 'verification') {
    check(payload.challenge && !sub.verified, 'subscription verification');
    sub.verified = true;
    return Response.json({challenge: payload.challenge});
  }
  check(sub.verified && h.get('x-mcp-subscription-id') === sub.id &&
    id === payload.eventId && payload.name === sub.name &&
    Object.keys(payload.data).join() === 'messageId', 'opaque event on correct subscription');
  if (sub.name === 'pepper.group_message') {
    await answerGroup(payload.data.messageId);
  } else {
    check(!messageId && payload.data.messageId === first.id &&
      !options.body.includes(first.photo.sha256), 'one opaque owner event');
    messageId = payload.data.messageId;
  }
  return new Response(null, {status: 204});
};

const {default: gateway} = await gatewayModule('index.mjs');
async function request(pathname, headers, body) {
  const jobs = [];
  const request = new Request('https://test.invalid' + pathname, {
    method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const result = await gateway.fetch(request, env, {waitUntil(job) {jobs.push(job);}});
  await Promise.all(jobs);
  if (pathname === '/bridge/input-photo') {
    check(result.status === 204, 'staging input');
    return;
  }
  check(result.status === 200, 'gateway ' + pathname + ' HTTP ' + result.status);
  if (pathname === '/bridge/photo') return Buffer.from(await result.arrayBuffer());
  return result.json();
}

async function rpc(method, params, expectError = false) {
  const data = await request('/mcp', {
    'oai-authenticated-user-email': env.BRIDGE_OWNER_EMAIL,
    'oai-authenticated-user-id': 'test-owner',
    accept: 'application/json, text/event-stream',
  }, {jsonrpc: '2.0', method, params, id: 1});
  check(data.result && !!data.result.isError === expectError, method + ' ' + (params.name ?? ''));
  return data.result;
}
async function tool(name, args) {
  const result = await rpc('tools/call', {name, arguments: args});
  return JSON.parse(result.content[0].text);
}
async function denyTools(prefix, messageId) {
  await rpc('tools/call', {name: prefix + 'read', arguments: {messageId}}, true);
  await rpc('tools/call', {name: prefix + 'reply', arguments: {messageId, text: 'Wrong route'}}, true);
}

// Act as the subscribed Dot only after verifying the callback signature.
async function answerGroup(messageId) {
  const expected = [['mention', 'Dot group'], ['mention', 'Dot guest'], ['reply', 'Followup'], ['reply', 'Withdrawn']];
  const index = groupMessages.length;
  check(index < expected.length && !groupMessages.some(m => m.messageId === messageId),
    'no duplicate, off-topic or private group event');
  await denyTools('pepper_', messageId);
  const message = await tool('pepper_group_read', {messageId});
  check(message.messageId === messageId && message.kind === expected[index][0] &&
    message.text === expected[index][1] && message.expiresAt > Date.now() &&
    message.chatId && message.senderId, 'exact group invocation');
  if (index) {
    check(message.chatId === groupMessages[0].chatId && message.senderId !== groupMessages[0].senderId &&
      (index === 1 || message.senderId === groupMessages[1].senderId), 'group and sender isolation');
  }
  groupMessages.push(message);
  if (message.text === 'Withdrawn') {
    mark('handling_group');
    return;
  }
  for (let i = 0; i < 2; i++) {
    const reply = await tool('pepper_group_reply', {messageId, text: 'Group reply to ' + message.text});
    check(reply.status === 'queued', 'queue group reply idempotently');
  }
}

const {events} = await rpc('events/list', {});
for (const sub of subscriptions) {
  check(events.some(e => e.name === sub.name), 'event discovery');
  sub.params = {
    name: sub.name, arguments: {},
    delivery: {mode: 'webhook', url: sub.callback, secret: 'whsec_' + sub.signingKey.toString('base64')},
  };
  sub.id = (await rpc('events/subscribe', sub.params)).id;
  check(sub.id && sub.verified, 'active subscription');
}

const notify = {requestId: 'test.1', text: 'Owner alert'};
let lost = false;
const groupReceipts = new Set();
async function sync(headers, body) {
  const {event, done} = body;
  const initial = event && !event.group && !first;
  if (event) {
    check(event.expiresAt > Date.now() && event.expiresAt <= Date.now() + 300000, 'deadline');
  }
  if (event?.group) {
    check(body.groupReplies && Object.keys(event).sort().join() === 'expiresAt,group,id,text' &&
      Object.keys(event.group).sort().join() === 'chatId,kind,senderId', 'group gate');
  } else if (event) {
    check(Object.keys(event).sort().join() === 'expiresAt,id,photo,text' && event.text === '' && event.photo.size>0, 'owner DM gate');
    first ??= event;
    check(first.id === event.id && first.expiresAt === event.expiresAt, 'replay identity');
  }
  if (done?.kind === 'reply' && groupMessages.some(m => m.messageId === done.id)) {
    check(!done.failed, 'group reply receipt');
    groupReceipts.add(done.id);
  } else if (done?.kind === 'reply') {
    check(done.id === messageId && !done.failed, 'reply receipt');
    check((await tool('pepper_notify', notify)).status === 'queued', 'queue alert');
  }
  check(headers['x-pepper-activity']==='1', 'worker negotiates progress');
  const result = await request('/bridge/sync', {authorization: headers.authorization,
    'x-pepper-activity':headers['x-pepper-activity']}, body);
  if (done?.kind === 'expire') {
    check(done.id === groupMessages[3]?.messageId, 'withdraw exact pending event');
    await denyTools('pepper_group_', done.id);
    mark('withdrawn');
  }
  if (event?.group) {
    check(!result.activity && groupMessages.some(m => m.messageId === event.id &&
      m.text === event.text && m.kind === event.group.kind &&
      m.senderId === event.group.senderId && m.chatId === event.group.chatId), 'exact group event');
    if (result.command) {
      check(result.command.kind === 'reply' && result.command.id === event.id &&
        result.command.group === true && !result.command.photo, 'group reply route');
    }
    return result;
  }
  if (initial) {
    check(messageId === event.id, 'webhook received');
    await denyTools('pepper_group_', messageId);
    check(result.activity?.id===messageId && result.activity.typing===false, 'queued without typing');
    mark('stored');
  }
  if (event && existsSync(path('read')) && !existsSync(path('seen.jpg'))) {
    const {content} = await rpc('tools/call',{name:'pepper_read',arguments:{messageId}});
    const incoming = JSON.parse(content[0].text);
    check(incoming.text === first.text && incoming.expiresAt === first.expiresAt, 'exact message');
    check(content.length===2 && content[1].type==='image' && content[1].mimeType==='image/jpeg','vision block');
    mark('seen.jpg',Buffer.from(content[1].data,'base64'));
  }
  if (event && existsSync(path('answer')) && !existsSync(path('received'))) {
    check(result.activity?.typing===true, 'agent is handling this DM');
    for (let i = 0; i < 2; i++) {
      const reply = await tool('pepper_reply_photo', {messageId, photo, caption: 'Owner reply'});
      check(reply.status === 'queued', 'queue reply idempotently');
    }
    mark('received');
  }
  if (result.command?.kind === 'reply') {
    check(result.activity?.typing===false, 'reply stops handling');
    check(existsSync(path('resume')) && result.command.id === messageId, 'replay after crash');
  }
  if (done?.kind === 'notify') {
    check(done.id === notify.requestId && !result.command, 'notification receipt');
    if (!lost) {
      lost = true;
      return null; // Simulate a lost HTTPS response after the gateway committed the receipt.
    }
    check((await tool('pepper_notify', notify)).status === 'sent', 'retry after lost response');
    const status = await tool('pepper_status', {});
    check(status.groupReplies && status.groupSubscription.active && status.subscription.active &&
      groupMessages.length === 4 && groupReceipts.size === 3,
      'independent subscriptions and group support after reconnect');
    for (const sub of subscriptions) await rpc('events/unsubscribe', sub.params);
    mark('completed');
  }
  return result;
}

const server = createServer({
  key: readFileSync(path('key.pem')), cert: readFileSync(path('cert.pem')),
}, async (req, res) => {
  check(req.method === 'POST' && ['/bridge/sync','/bridge/photo','/bridge/input-photo'].includes(req.url), 'sync path');
  check(req.headers['oai-sites-authorization'] === 'Bearer ' + process.env.BRIDGE_SITE_TOKEN &&
    req.headers.authorization === 'Bearer ' + env.BRIDGE_WORKER_TOKEN, 'private ingress');
  if (req.url === '/bridge/input-photo') {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    await request(req.url,{
      authorization:req.headers.authorization,
      'Content-Type':req.headers['content-type'],
      'x-pepper-event':req.headers['x-pepper-event'],
      'x-pepper-expires':req.headers['x-pepper-expires'],
    },Buffer.concat(parts));
    res.writeHead(204);
    return res.end();
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (req.url === '/bridge/photo') {
    const bytes = await request(req.url,{authorization:req.headers.authorization},JSON.parse(raw));
    res.writeHead(200, {'Content-Type':'application/octet-stream','Content-Length':bytes.length});
    return res.end(bytes);
  }
  const result = await sync(req.headers, JSON.parse(raw));
  if (!result) return res.destroy();
  res.writeHead(200, {'Content-Type': 'application/json'});
  res.end(JSON.stringify(result));
});
server.listen(0, '127.0.0.1', () => mark('origin', 'https://127.0.0.1:' + server.address().port));
