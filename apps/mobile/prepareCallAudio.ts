// One app process owns the local audio devices. Screens register only while
// they can own a recorder or player. Ringing alone never runs these hooks.
type ReleaseAudio = () => void | Promise<void>;
const owners = new Set<ReleaseAudio>();

export function onPrepareCallAudio(release: ReleaseAudio): () => void {
  owners.add(release);
  return () => { owners.delete(release); };
}

// The caller must recheck the invitation and session after native teardown.
// A rejected release blocks acquisition instead of racing another recorder.
export async function prepareCallAudio(): Promise<void> {
  await Promise.all([...owners].map(async release => release()));
}
