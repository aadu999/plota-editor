/**
 * What a file handed to the PowerPoint importer really is, and an error that
 * says what is wrong, why, and what to do about it, before any parsing.
 */

const has = (b: Uint8Array, s: string, limit = b.length): boolean => {
  // ASCII or UTF-16LE (OLE directory entries are UTF-16)
  const a = new TextEncoder().encode(s);
  const u = new Uint8Array(a.length * 2);
  a.forEach((c, i) => { u[i * 2] = c; });
  const scan = (n: Uint8Array): boolean => {
    outer: for (let i = 0; i + n.length <= Math.min(b.length, limit); i++) {
      for (let j = 0; j < n.length; j++) if (b[i + j] !== n[j]) continue outer;
      return true;
    }
    return false;
  };
  return scan(a) || scan(u);
};

/** Throws a three-part error (problem — cause — fix) for anything that is not a readable .pptx/.potx. */
export function assertPowerPoint(bytes: Uint8Array, fileName = 'the file'): void {
  const name = fileName.split(/[\\/]/).pop() || 'the file';
  if (!bytes.length) throw new Error(`${name} is empty — nothing was uploaded or the download failed — re-export it from PowerPoint and try again`);
  const b0 = bytes[0]; const b1 = bytes[1]; const b2 = bytes[2]; const b3 = bytes[3];
  // OLE compound file: an encrypted OOXML package, or a legacy binary .ppt / .pot
  if (b0 === 0xD0 && b1 === 0xCF && b2 === 0x11 && b3 === 0xE0) {
    if (has(bytes, 'EncryptionInfo') || has(bytes, 'EncryptedPackage')) {
      throw new Error(`${name} is password-protected — PowerPoint encrypts the whole file, so its slides cannot be read — open it in PowerPoint, remove the password (File › Info › Protect Presentation › Encrypt with Password, clear it) and save it again as .pptx`);
    }
    throw new Error(`${name} is a legacy PowerPoint 97-2003 file (.ppt/.pot) — only the .pptx / .potx format can be read — open it in PowerPoint or LibreOffice and save it as .pptx (soffice --headless --convert-to pptx "${name}")`);
  }
  if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46) throw new Error(`${name} is a PDF — a PDF has no layouts or placeholders to reuse — use the original .pptx or .potx`);
  if (b0 === 0x50 && b1 === 0x4B) return;
  throw new Error(`${name} is not a PowerPoint file — it is neither a .pptx nor a .potx package (no ZIP signature) — check that the right file was given and that it downloaded completely`);
}

/** The error for a ZIP that is not a PowerPoint package, from its entry names. */
export function notPowerPointZip(names: string[], fileName = 'the file'): Error {
  const name = fileName.split(/[\\/]/).pop() || 'the file';
  if (names.some((n) => n.startsWith('word/'))) return new Error(`${name} is a Word document — the importer reads PowerPoint packages — export the template from PowerPoint as .pptx or .potx`);
  if (names.some((n) => n.startsWith('xl/'))) return new Error(`${name} is an Excel workbook — the importer reads PowerPoint packages — use the .pptx or .potx template`);
  if (names.includes('content.xml') && names.includes('mimetype')) return new Error(`${name} is an OpenDocument file (.odp) — only .pptx / .potx are read — save it from LibreOffice Impress as PowerPoint (.pptx)`);
  return new Error(`${name} is a ZIP but not a PowerPoint package — it has no ppt/presentation.xml — export the template from PowerPoint as .pptx or .potx`);
}
