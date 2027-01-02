import fs from 'fs';
import { FlowError, ErrorCodes } from './errors.js';

const ISO_IMAGE_BRANDS = new Set(['avif', 'avis', 'heic', 'heix', 'heif', 'mif1', 'msf1']);

/** Whether the path is a regular file whose first bytes are those of an image. */
export function isImageFile(file) {
  let fd;
  try {
    // stat first: opening a FIFO would block.
    if (!fs.statSync(file).isFile()) return false;
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    const text = head.toString('latin1');
    return text.startsWith('\x89PNG\r\n\x1a\n')
      || text.startsWith('\xff\xd8\xff')
      || text.startsWith('GIF87a') || text.startsWith('GIF89a')
      || (text.startsWith('RIFF') && text.slice(8) === 'WEBP')
      || (text.slice(4, 8) === 'ftyp' && ISO_IMAGE_BRANDS.has(text.slice(8)));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Reference images are uploaded to Google, so a path to anything else (a key,
 * a config file) is refused, whatever its extension says.
 * @param {string[]} files
 * @returns {string[]} the same files
 */
export function assertImageFiles(files) {
  const rejected = files.filter((file) => !isImageFile(file));
  if (rejected.length > 0) {
    throw new FlowError(ErrorCodes.INVALID_PARAMS,
      `Not an image file (PNG, JPEG, WebP, GIF, AVIF or HEIC): ${rejected.join(', ')}`, { rejected });
  }
  return files;
}
