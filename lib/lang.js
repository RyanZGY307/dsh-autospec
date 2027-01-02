// Lightweight language choice for generated prompts and notes.
// Defaults to Chinese when there is no clear English-only text.
export function prefersZh(text) {
  const value = String(text ?? '')
  if (/[\u3400-\u9fff]/.test(value)) return true
  return !/[A-Za-z]/.test(value)
}
