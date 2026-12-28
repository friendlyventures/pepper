// Preview support doesn't determine whether a file can travel. Route likely
// visual media to conversion first, even when Explorer omits the MIME type.
const photos = /\.(?:jpe?g|jpe|jfif|jxl|png|apng|gif|heic|heif|hif|avif|webp|bmp|tiff?|ico|svgz?|dng|cr[23w]|arw|nef|nrw|orf|rw2|raf|pef|srw|raw)$/i;
const videos = /\.(?:mp4|m4v|mov|qt|webm|mkv|avi|mpe?g|mpv|3gp2?|3g2|mts|m2ts|wmv|flv|ogv|vob)$/i;

export function isDocumentDrop(name: string, mime = '') {
  return !/^(image|video)\//i.test(mime) && !photos.test(name) && !videos.test(name);
}

// An extensionless or mislabeled photo or movie must not silently bypass
// metadata removal. The user can still explicitly choose the original.
export function checkDocumentHeader(bytes: Uint8Array) {
  const head = String.fromCharCode(...bytes.subarray(0, 16));
  if (/^(?:\xff\xd8\xff|\x89PNG\r\n\x1a\n|GIF8[79]a|II\x2a\x00|MM\x00\x2a|\x1a\x45\xdf\xa3)/.test(head)
      || (head.startsWith('RIFF') && /^(WEBP|AVI )/.test(head.slice(8)))
      || (head.slice(4, 8) === 'ftyp' && !/^M4[ABP] /.test(head.slice(8)))) {
    throw new Error('To attach this media as a file, choose + and then Choose File.');
  }
}
