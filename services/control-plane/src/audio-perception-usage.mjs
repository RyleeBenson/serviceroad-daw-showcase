/** Complete modality accounting for this text-output native-audio protocol. */
export function nativeAudioUsageConsistent(usage, {contextTokens=128000,maximumOutputTokens=2000}={}) {
  const nonnegative = value => Number.isSafeInteger(value) && value >= 0;
  if (!usage || !['prompt_tokens','completion_tokens','total_tokens'].every(key=>nonnegative(usage[key])) || usage.prompt_tokens > contextTokens || usage.completion_tokens > maximumOutputTokens || usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens) return false;
  const input=usage.prompt_tokens_details,output=usage.completion_tokens_details;
  if (!input || !output || !nonnegative(input.audio_tokens) || input.audio_tokens < 1 || !nonnegative(input.text_tokens) || input.audio_tokens + input.text_tokens !== usage.prompt_tokens || (input.image_tokens ?? 0) !== 0) return false;
  if (!nonnegative(output.text_tokens) || output.text_tokens !== usage.completion_tokens || output.audio_tokens !== 0 || (output.reasoning_tokens ?? 0) !== 0) return false;
  for (const details of [input,output]) for(const [key,value] of Object.entries(details)) if (key.endsWith('_tokens') && (!nonnegative(value) || value > usage.total_tokens)) return false;
  return true;
}
