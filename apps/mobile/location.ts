import { isGroupId } from './groups';
import type { Message, Person } from './model';

export type LocationFix = {
  latitude: number;
  longitude: number;
  /** Horizontal uncertainty in metres. A manually placed pin has zero. */
  accuracy: number;
  timestamp: number;
};

export type SharedLocation = LocationFix & { expiresAt?: number; stoppedAt?: number };

export function canShareLocation(person: Person) {
  return !person.deleted && !person.bot;
}

export function canShareLiveLocation(person: Person) {
  return canShareLocation(person) && !person.saved && !person.group && !isGroupId(person.id);
}

// Human-readable for older clients. Never include a web URL that could
// trigger an unfurl. A received body is display data, never a tracking task.
const marker = '📍 Location\ngeo:';
const fields = /^(-?\d{1,2}\.\d{6}),(-?\d{1,3}\.\d{6});u=(\d{1,7})\nTime: (\d{1,13})(?:\nLive until: (\d{1,13})(?:\nStopped: (\d{1,13}))?)?$/;
const maxDuration = 8 * 60 * 60 * 1000;

function validTime(t: number) {
  return Number.isSafeInteger(t) && t > 0 && t < 10_000_000_000_000;
}

function valid({ latitude, longitude, accuracy, timestamp, expiresAt, stoppedAt }: SharedLocation) {
  return Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
    Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 1_000_000 && validTime(timestamp) &&
    (expiresAt === undefined
      ? stoppedAt === undefined
      : validTime(expiresAt) && expiresAt > timestamp && expiresAt - timestamp <= maxDuration &&
        (stoppedAt === undefined || (validTime(stoppedAt) && stoppedAt >= timestamp && stoppedAt <= expiresAt)));
}

function coordinate(value: number) {
  const decimal = value.toFixed(6);
  return decimal === '-0.000000' ? '0.000000' : decimal;
}

export function locationCoordinates(value: LocationFix, separator = ', ') {
  return coordinate(value.latitude) + separator + coordinate(value.longitude);
}

export function encodeLocation(value: SharedLocation) {
  if (!valid(value)) throw new Error('Invalid location or sharing time.');
  const { accuracy, timestamp, expiresAt, stoppedAt } = value;
  return marker + locationCoordinates(value, ',') + ';u=' + Math.ceil(accuracy) +
    '\nTime: ' + timestamp +
    (expiresAt === undefined ? '' : '\nLive until: ' + expiresAt) +
    (stoppedAt === undefined ? '' : '\nStopped: ' + stoppedAt);
}

export function parseLocation(body: string): SharedLocation | undefined {
  if (body.length > 160 || !body.startsWith(marker)) return;
  const match = fields.exec(body.slice(marker.length));
  if (!match) return;
  const value: SharedLocation = {
    latitude: Number(match[1]), longitude: Number(match[2]),
    accuracy: Number(match[3]), timestamp: Number(match[4]),
  };
  if (match[5]) value.expiresAt = Number(match[5]);
  if (match[6]) value.stoppedAt = Number(match[6]);
  if (valid(value) && encodeLocation(value) === body) return value;
}

function snapshot({ latitude, longitude, accuracy, timestamp }: LocationFix): LocationFix {
  return { latitude, longitude, accuracy, timestamp };
}

export function staticLocationBody(body: string) {
  const value = parseLocation(body);
  return value?.expiresAt ? encodeLocation(snapshot(value)) : body;
}

export function messageLocation(message: Message): SharedLocation | undefined {
  if (message.image || message.attachment || message.botNotice || message.botAuthorName ||
      message.mentions?.length || message.linkPreview) return;
  const value = parseLocation(message.body);
  if (!value?.expiresAt) return value;
  // Older servers can forward the original text unchanged. A copy has no
  // ongoing relationship to its source, even before the original expires.
  return message.forwardedFrom || message.notificationPreview || message.sender === message.recipient ||
    isGroupId(message.recipient) ? snapshot(value) : value;
}

export function isLiveLocation(value: SharedLocation, now = Date.now()) {
  return value.expiresAt !== undefined && value.stoppedAt === undefined &&
    valid(value) && value.timestamp <= now && now < value.expiresAt;
}

export function locationLabel(value: SharedLocation, now = Date.now()) {
  if (!value.expiresAt) return 'Location';
  return isLiveLocation(value, now) ? 'Live location' : 'Location sharing ended';
}

export const googleMapsScheme = 'comgooglemaps://';

export function locationMapsUrl(value: SharedLocation, provider: 'apple' | 'google' | 'google-ios') {
  if (!valid(value)) throw new Error('Invalid location.');
  const coordinates = encodeURIComponent(locationCoordinates(value, ','));
  if (provider === 'google-ios') return googleMapsScheme + '?q=' + coordinates;
  return provider === 'apple'
    ? 'https://maps.apple.com/?ll=' + coordinates + '&q=Location'
    : 'https://www.google.com/maps/search/?api=1&query=' + coordinates;
}

// Leave the origin to the maps app. A received pin never supplies a URL.
export function locationDirectionsUrl(value: SharedLocation, provider: 'apple' | 'google') {
  if (!valid(value)) throw new Error('Invalid location.');
  const destination = encodeURIComponent(locationCoordinates(value, ','));
  return provider === 'apple'
    ? 'https://maps.apple.com/?daddr=' + destination
    : 'https://www.google.com/maps/dir/?api=1&destination=' + destination;
}
