const PUBLIC_ID = 1514285265;
const OWNER_ID = 159575147;

export function publicSourceRepository(repositories) {
  return repositories.find(repo =>
    repo?.id === PUBLIC_ID && repo.owner?.id === OWNER_ID &&
    repo.full_name === 'friendlyventures/pepper' &&
    repo.visibility === 'public' && !repo.archived && repo.default_branch === 'main');
}
