// The PATH given to the programs this step starts (LibreOffice, pdftoppm, FFmpeg, ffprobe).
//
// On Linux and macOS an empty PATH, an empty entry in it ('/usr/bin::/bin') and a relative entry
// ('.') all mean the current folder, so a file named 'soffice' or 'ffmpeg' there would run in
// place of the installed program. Only absolute folders are kept. When none is left, for example
// because PATH is not set, the usual system folders are searched.
import { delimiter, isAbsolute } from 'node:path';

const USUAL_PROGRAM_FOLDERS = ['/usr/local/bin', '/usr/bin', '/bin'];
// The installer of LibreOffice for macOS puts soffice here and nowhere on PATH. It is searched last,
// so an soffice that someone put on PATH is still the one that runs.
const MAC_LIBREOFFICE_FOLDER = '/Applications/LibreOffice.app/Contents/MacOS';

export function programSearchPath(parentPath: string | undefined = process.env.PATH, platform: NodeJS.Platform = process.platform): string {
  const folders = (parentPath ?? '').split(delimiter);
  const absoluteFolders = folders.filter((folder) => isAbsolute(folder));
  const searched = absoluteFolders.length > 0 ? absoluteFolders : USUAL_PROGRAM_FOLDERS;
  return [...searched, ...(platform === 'darwin' ? [MAC_LIBREOFFICE_FOLDER] : [])].join(delimiter);
}
