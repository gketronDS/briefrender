// The PATH given to the programs this step starts (LibreOffice, pdftoppm, FFmpeg, ffprobe).
//
// On Linux and macOS an empty PATH, an empty entry in it ('/usr/bin::/bin') and a relative entry
// ('.') all mean the current folder, so a file named 'soffice' or 'ffmpeg' there would run in
// place of the installed program. Only absolute folders are kept. When none is left, for example
// because PATH is not set, the usual system folders are searched.
import { delimiter, isAbsolute } from 'node:path';

const USUAL_PROGRAM_FOLDERS = ['/usr/local/bin', '/usr/bin', '/bin'];

export function programSearchPath(parentPath: string | undefined = process.env.PATH): string {
  const folders = (parentPath ?? '').split(delimiter);
  const absoluteFolders = folders.filter((folder) => isAbsolute(folder));
  const searched = absoluteFolders.length > 0 ? absoluteFolders : USUAL_PROGRAM_FOLDERS;
  return searched.join(delimiter);
}
