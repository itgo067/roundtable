// Just enough tar for one file (docs/computer.md, «Files»): the Docker
// archive API takes and returns tar streams. ustar, regular files only.

function octal(buf, value, offset, length) {
  const s = value.toString(8).padStart(length - 1, '0');
  buf.write(`${s}\0`, offset, length, 'ascii');
}

/** A tar with ONE regular file `name` (a plain basename, ≤ 100 bytes). */
export function tarOneFile(name, data, { uid = 1000, gid = 1000, mode = 0o644, mtime } = {}) {
  if (!name || Buffer.byteLength(name) > 100 || name.includes('/')) {
    throw new Error('tar: invalid file name');
  }
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  octal(header, mode, 100, 8);
  octal(header, uid, 108, 8);
  octal(header, gid, 116, 8);
  octal(header, data.length, 124, 12);
  octal(header, Math.floor((mtime ?? Date.now()) / 1000), 136, 12);
  header.fill(0x20, 148, 156); // checksum field counts as spaces
  header.write('0', 156, 1, 'ascii'); // regular file
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad, 0), Buffer.alloc(1024, 0)]);
}

/**
 * The first entry of a tar: `{ name, type, size, data }`. `type` is the
 * typeflag ('0' regular, '5' directory, '2' symlink…). Null when empty.
 */
export function readFirstEntry(tar) {
  if (tar.length < 512) return null;
  const header = tar.subarray(0, 512);
  if (header.every((b) => b === 0)) return null;
  const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
  const size = parseInt(
    header.subarray(124, 136).toString('ascii').replace(/\0.*$/s, '').trim() || '0',
    8
  );
  const type = String.fromCharCode(header[156] || 48);
  return { name, type, size, data: tar.subarray(512, 512 + size) };
}
