/** Opt-in native whole-range processing. These are transport capacity bounds,
 * not a musical phrase duration, and exceeding them never licenses cropping. */
export const WHOLE_SOURCE_TRANSCRIPTION_POLICY = 'whole-source-transcription-v1';
export const AUTHOR_MULTIWINDOW_PROTOCOL = 'service-road-sheetsage2-author-multiwindow-v1';
export const AUTHOR_MULTIWINDOW_MAX_PREPARED_BYTES = 32 * 1024 ** 2;
export const AUTHOR_MULTIWINDOW_MAX_SECONDS = Math.floor((AUTHOR_MULTIWINDOW_MAX_PREPARED_BYTES - 44) / (24000 * 2));
export const isAuthorTranscriptionProtocol = protocol => ['service-road-sheetsage2-author-v1', AUTHOR_MULTIWINDOW_PROTOCOL].includes(protocol);
