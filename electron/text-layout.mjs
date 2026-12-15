export function wrapClipText(value) {
  // Keep the same line breaks in the canvas preview and the exported video.
  const width = 22;
  return String(value ?? '').trim().split(/\r?\n/).flatMap((line) => {
    const wrapped = [];
    let current = '';
    for (const word of line.trim().split(/\s+/)) {
      const characters = Array.from(word);
      const chunks = [];
      while (characters.length > width) chunks.push(characters.splice(0, width).join(''));
      chunks.push(characters.join(''));
      for (const chunk of chunks) {
        const next = current ? current + ' ' + chunk : chunk;
        if (Array.from(next).length <= width) current = next;
        else {
          wrapped.push(current);
          current = chunk;
        }
      }
    }
    return [...wrapped, current];
  }).join('\n');
}
