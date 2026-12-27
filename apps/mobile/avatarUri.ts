// Profiles carry raw base64. The PNG signature is distinct from legacy JPEGs.
export function avatarUri(photo: string): string {
  return (photo.startsWith('iVBORw0KGgo') ? 'data:image/png;base64,' : 'data:image/jpeg;base64,') + photo;
}
