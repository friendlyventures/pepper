import type { Colors } from '../../../packages/brand/themes';
import type { Person } from '../../mobile/model';
import { avatarSwatch } from '../../mobile/avatarTint';

export { avatarSwatch };

export function pinTint(person: Person, colors: Colors) {
  if (person.saved) return colors.primary;
  if (person.photo) return undefined;
  return person.group ? colors.selection : colors[avatarSwatch(person.id)];
}
