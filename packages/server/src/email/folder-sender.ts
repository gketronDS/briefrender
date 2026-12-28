// The free stand-in for a real mail service: every mail becomes two files in a folder, and nothing
// leaves the computer. Open the .html file to see the mail as its reader would.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EmailSender } from './email-types.ts';

export function folderSender(folder: string): EmailSender {
  return {
    send: async (mail) => {
      const path = join(folder, `${mail.kind}-${mail.id}`);
      // Only for the user of this computer: an invitation holds a secret link.
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(`${path}.txt`, `From: ${mail.from}\nTo: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n`, { mode: 0o600 });
      await writeFile(`${path}.html`, mail.html, { mode: 0o600 });
      return { kind: 'accepted', providerMessageId: `folder:${mail.id}` };
    },
  };
}
