import { Component, createRef, type ReactNode } from 'react';
import type { ReactionPill } from '../../../mobile/groups';

const spring = { duration: 400, easing: 'cubic-bezier(.22,.9,.24,1)' };

function pop(element: Element) {
  element.animate([
    { transform: 'scale(.08)' },
    { transform: 'scale(1.07)', offset: .42 },
    { transform: 'scale(.985)', offset: .72 },
    { transform: 'scale(1)' },
  ], { duration: 400, easing: 'ease-out' });
  element.animate({ opacity: [0, 1] }, { duration: 200, easing: 'ease-out' });
}

type Props = { pills: ReactionPill[]; children: ReactNode };

// React's pre-mutation snapshot catches the actual on-screen size, even when
// a second reaction interrupts the first. No observers or reads on scroll.
export class ReactionStrip extends Component<Props> {
  private row = createRef<HTMLDivElement>();
  private resize?: Animation;
  private wrap?: Animation;

  getSnapshotBeforeUpdate(previous: Props) {
    const { pills } = this.props;
    if (pills.length === previous.pills.length && pills.every((p, i) => {
      const old = previous.pills[i];
      return p.emoji === old.emoji && p.count === old.count && p.mine === old.mine &&
        p.people.length === old.people.length && p.people.every((person, j) => person.id === old.people[j].id);
    })) return null;

    const row = this.row.current!;
    const bubble = row.closest<HTMLElement>('.chat-bubble')!;
    const buttons = row.querySelectorAll<HTMLButtonElement>('button:not([inert])');
    return {
      bubble, size: bubble.getBoundingClientRect(),
      items: previous.pills.map((pill, i) => ({
        pill, button: buttons[i], x: buttons[i].offsetLeft, y: buttons[i].offsetTop,
      })),
    };
  }

  componentDidUpdate(_: Props, _state: unknown, before: ReturnType<ReactionStrip['getSnapshotBeforeUpdate']>) {
    if (!before) return;
    this.resize?.cancel();
    this.wrap?.cancel();
    const row = this.row.current!;
    row.querySelectorAll('[inert]').forEach(ghost => ghost.remove());
    const { bubble, size, items } = before;
    const selected = row.querySelector<HTMLButtonElement>('[aria-pressed=true]');
    if (selected && !items.some(item => item.pill.mine && item.button === selected) &&
        row.scrollHeight > row.clientHeight) row.scrollTop = selected.offsetTop;
    if (document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches || !size.width) return;

    // Animate the actual box. The timeline's resize observer keeps the live
    // edge pinned and neither the media nor the caption gets scaled.
    const end = bubble.getBoundingClientRect();
    const positions = Array.from(row.querySelectorAll('button'), button =>
      ({ button, x: button.offsetLeft, y: button.offsetTop }));
    const inline = row.parentElement === bubble;
    if (inline && (size.height !== end.height || size.width !== end.width)) {
      const dimensions: PropertyIndexedKeyframes = { height: [size.height + 'px', end.height + 'px'] };
      if (size.width !== end.width) {
        dimensions.width = [size.width + 'px', end.width + 'px'];
        // Keep the final line breaks as the bubble reveals the new pills.
        this.wrap = row.animate({ width: [end.width + 'px', end.width + 'px'] }, spring);
      }
      this.resize = bubble.animate(dimensions, spring);
    }
    positions.forEach(({ button, x, y }) => {
      const old = items.find(item => item.button === button);
      if (!old) return pop(button);
      if (old.x !== x || old.y !== y) {
        button.animate({ translate: [`${old.x - x}px ${old.y - y}px`, 'none'] }, spring);
      }
      button.querySelectorAll<HTMLElement>('[data-reactor]').forEach(avatar => {
        if (!old.pill.people.some(person => person.id === avatar.dataset.reactor)) pop(avatar);
      });
    });
    for (const { button, x, y } of items) {
      if (row.contains(button)) continue;
      // Let the removed button fade outside normal flow. An empty media
      // overlay is already absolute and needs its last button for height.
      button.inert = true;
      if (inline || positions.length) {
        Object.assign(button.style, { position: 'absolute', left: x + 'px', top: y + 'px' });
      }
      row.append(button);
      const exit = button.animate({ opacity: [1, 0], scale: [1, .7] }, { duration: 200, easing: 'ease-out' });
      exit.onfinish = exit.oncancel = () => button.remove();
    }
  }

  render() {
    return <div className="chat-reactions" ref={this.row} data-empty={!this.props.pills.length}>{this.props.children}</div>;
  }
}
