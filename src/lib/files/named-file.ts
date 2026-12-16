/** Require a whole filename, including its extension. A shorter suffix is
 * never evidence that the user selected a file. Ambiguous text falls back
 * to the normal selection flow, with no substitution based on similarity. */
export function mentionsFile(text: string, filename: string): boolean {
  const prompt = text.normalize("NFC").toLowerCase();
  const name = filename.normalize("NFC").toLowerCase().trim();
  if (!name) return false;
  for (let pos = prompt.indexOf(name); pos >= 0; pos = prompt.indexOf(name, pos + 1)) {
    const left = prompt.slice(0, pos);
    const right = prompt.slice(pos + name.length);
    if (/^[\w-]|^\.[\w]/.test(right)) continue;
    if (!left || /[\s"'“‘《「【（([<：:,，、;；。!?！？`/\\]$/.test(left) ||
        /(?:请看|看|解|图中|根据|依据|按照|按|打开|读取|查看|讲解|分析|用|仅用|文件|讲义|原图|在|和|与|及|对|参考|从)$/.test(left)) return true;
  }
  return false;
}

export function namedFileCount(text: string, kind: "image" | "pdf") {
  const pattern = kind === "image" ? /\S\.(?:png|jpe?g|webp)(?![\w-]|\.\w)/gi : /\S\.pdf(?![\w-]|\.\w)/gi;
  return text.match(pattern)?.length ?? 0;
}
