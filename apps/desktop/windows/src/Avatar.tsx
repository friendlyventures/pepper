import { avatarUri } from '../../../mobile/avatarUri';
import { avatarSwatch } from '../../shared/avatar';
import { groupAvatarInitials, groupAvatarTiles } from '../../../mobile/groups';
import type { Person } from '../../../mobile/model';
import { isDarkTheme, useAppearance } from '../../../mobile/appearance';
import cayenne from '../../../mobile/assets/splash-icon.png';
import ember from '../../../mobile/assets/splash-icon-dark.png';
import newsIcon from '../../../mobile/assets/icon.png';

export function OnlineDot({ online }: { online: boolean }) {
  return <span className="win-online-dot" role="img" aria-hidden={!online} aria-label="Online" />;
}

export function Mark({ size = 64 }: { size?: number }) {
  const { active } = useAppearance();
  const icon = isDarkTheme(active) ? ember : cayenne;
  return <img className="win-mark" alt="" src={icon} width={size} height={size} draggable={false} />;
}

export function NewsAvatar({ size }: { size: number }) {
  return <img className="win-avatar" alt="" src={newsIcon} width={size} height={size} draggable={false} />;
}

export function Avatar({ person, size = 36 }: { person: Person; size?: number }) {
  if (person.saved) {
    return <span aria-hidden className="win-avatar" style={{
      width: size, height: size, backgroundColor: 'var(--primary)', color: 'var(--onPrimary)',
    }}>
      <svg viewBox="0 0 24 24" width="54%" height="54%" fill="currentColor">
        <path d="M5 4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v17a.75.75 0 0 1-1.19.61L12 17.45l-5.81 4.16A.75.75 0 0 1 5 21Z"/>
      </svg>
    </span>;
  }
  if (person.photo && !person.deleted) {
    return <img className="win-avatar" src={avatarUri(person.photo)}
      style={{ width: size, height: size }} alt="" draggable={false} />;
  }
  if (person.group && !person.deleted) {
    const tiles = groupAvatarTiles(person);
    return <span aria-hidden className="win-avatar win-group-avatar" style={{ width: size, height: size, fontSize: Math.round(size * .38) }}>
      {tiles.length ? tiles.map(tile => (
        <span key={tile.person.id} style={{ position: 'absolute', display: 'flex', left: tile.x * size, top: tile.y * size }}>
          <Avatar person={tile.person} size={tile.size * size}/>
        </span>
      )) : groupAvatarInitials(person) || <svg viewBox="0 0 28 20" width="56%" height="56%" fill="currentColor">
        <circle cx="17.5" cy="5" r="4.3"/><circle cx="7" cy="6" r="3.4"/>
        <path d="M8.5 18c0-4 4.5-7 9-7s9 3 9 7q0 1.5-2 1.5h-14q-2 0-2-1.5M1 17c0-3.5 3.4-6 6-6q1.7 0 3 .7c-2 1.7-3.1 4-3 6.5H2q-1 0-1-1.2"/>
      </svg>}
    </span>;
  }
  const words = person.name.trim().split(/\s+/);
  const initials = [words[0], words.length > 1 ? words.at(-1) : '']
    .map(word => Array.from(word ?? '')[0]).join('').toUpperCase();
  const color = person.deleted ? 'surface' : avatarSwatch(person.id);
  return <span aria-hidden className="win-avatar" style={{
    width: size, height: size, fontSize: Math.round(size * .38), backgroundColor: 'var(--' + color + ')',
  }}>{person.deleted ? '–' : initials}</span>;
}
