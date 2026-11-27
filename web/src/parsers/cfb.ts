// Lecteur minimal de conteneurs OLE/CFB (.doc, .xls anciens).
export type Cfb = { find(name: string): Uint8Array | null; names(): string[] };

const SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const FREE = 0xffffffff;
const ENDOFCHAIN = 0xfffffffe;

export function readCfb(bytes: Uint8Array): Cfb {
  if (bytes.length < 512 || SIG.some((b, i) => bytes[i] !== b)) throw new Error("Ce n'est pas un fichier Office ancien valide");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sectorSize = 1 << dv.getUint16(0x1e, true);
  const miniSize = 1 << dv.getUint16(0x20, true);
  const dirStart = dv.getUint32(0x30, true);
  const cutoff = dv.getUint32(0x38, true);
  const miniFatStart = dv.getUint32(0x3c, true);
  const difatStart = dv.getUint32(0x44, true);
  const difatCount = dv.getUint32(0x48, true);
  const sectorOff = (s: number) => (s + 1) * sectorSize;

  const difat: number[] = [];
  for (let i = 0; i < 109; i++) {
    const v = dv.getUint32(0x4c + i * 4, true);
    if (v !== FREE) difat.push(v);
  }
  let ds = difatStart;
  for (let i = 0; i < difatCount && ds !== ENDOFCHAIN && ds !== FREE; i++) {
    const off = sectorOff(ds);
    if (off + sectorSize > bytes.length) break;
    for (let j = 0; j < sectorSize / 4 - 1; j++) {
      const v = dv.getUint32(off + j * 4, true);
      if (v !== FREE) difat.push(v);
    }
    ds = dv.getUint32(off + sectorSize - 4, true);
  }
  const fat: number[] = [];
  for (const s of difat) {
    const off = sectorOff(s);
    if (off + sectorSize > bytes.length) continue;
    for (let j = 0; j < sectorSize / 4; j++) fat.push(dv.getUint32(off + j * 4, true));
  }
  const chain = (start: number): number[] => {
    const out: number[] = [];
    let s = start;
    const seen = new Set<number>();
    while (s !== ENDOFCHAIN && s !== FREE && s < fat.length && !seen.has(s)) {
      seen.add(s);
      out.push(s);
      s = fat[s];
    }
    return out;
  };
  const readChain = (start: number, size?: number): Uint8Array => {
    const secs = chain(start);
    const buf = new Uint8Array(secs.length * sectorSize);
    secs.forEach((s, i) => {
      const off = sectorOff(s);
      buf.set(bytes.subarray(off, Math.min(off + sectorSize, bytes.length)), i * sectorSize);
    });
    return size != null ? buf.subarray(0, Math.min(size, buf.length)) : buf;
  };

  const dir = readChain(dirStart);
  const ddv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  type Entry = { name: string; type: number; start: number; size: number };
  const entries: Entry[] = [];
  for (let off = 0; off + 128 <= dir.length; off += 128) {
    const nameLen = ddv.getUint16(off + 0x40, true);
    const type = dir[off + 0x42];
    if (!type) continue;
    let name = "";
    for (let i = 0; i < Math.max(0, nameLen - 2); i += 2) name += String.fromCharCode(ddv.getUint16(off + i, true));
    entries.push({ name, type, start: ddv.getUint32(off + 0x74, true), size: ddv.getUint32(off + 0x78, true) });
  }
  const root = entries.find((e) => e.type === 5);
  let miniStream: Uint8Array | null = null;
  let miniFat: number[] | null = null;
  const ensureMini = () => {
    if (miniStream && miniFat) return;
    miniStream = root ? readChain(root.start, root.size) : new Uint8Array();
    const mf = readChain(miniFatStart);
    const mdv = new DataView(mf.buffer, mf.byteOffset, mf.byteLength);
    miniFat = [];
    for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mdv.getUint32(i, true));
  };
  const readEntry = (e: Entry): Uint8Array => {
    if (e.size < cutoff) {
      ensureMini();
      const out = new Uint8Array(e.size);
      let s = e.start;
      let pos = 0;
      const seen = new Set<number>();
      while (s !== ENDOFCHAIN && s !== FREE && pos < e.size && !seen.has(s)) {
        seen.add(s);
        const off = s * miniSize;
        const part = miniStream!.subarray(off, off + miniSize);
        out.set(part.subarray(0, Math.min(part.length, e.size - pos)), pos);
        pos += miniSize;
        s = miniFat![s] ?? ENDOFCHAIN;
      }
      return out;
    }
    return readChain(e.start, e.size);
  };
  return {
    find(name) {
      const e = entries.find((x) => x.type === 2 && x.name === name);
      return e ? readEntry(e) : null;
    },
    names: () => entries.filter((e) => e.type === 2).map((e) => e.name),
  };
}
