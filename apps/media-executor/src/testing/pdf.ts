// Makes small PDF files for tests, so that no made-up document has to be kept in the repository.

export interface TestPage {
  // Each text with its place in points, measured from the page's bottom left corner.
  texts?: { text: string; x: number; y: number; size?: number }[];
  // More keys of the page, such as '/Rotate 90' or '/CropBox [0 0 300 300]'.
  more?: string;
}

// Pages of 612 by 792 points (US Letter).
export function pdfBytes(pages: TestPage[]): Uint8Array {
  const FONT_OBJECT = 3;
  const FIRST_PAGE_OBJECT = 4;
  const pageObject = (index: number): number => FIRST_PAGE_OBJECT + index * 2;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${pageObject(index)} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...pages.flatMap((page, index) => {
      const content = (page.texts ?? [])
        .map((entry) => `BT /F1 ${entry.size ?? 12} Tf ${entry.x} ${entry.y} Td (${entry.text.replace(/[\\()]/g, '\\$&')}) Tj ET`)
        .join('\n');
      return [
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] ${page.more ?? ''} /Contents ${pageObject(index) + 1} 0 R`
          + ` /Resources << /Font << /F1 ${FONT_OBJECT} 0 R >> >> >>`,
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      ];
    }),
  ];

  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = file.length;
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const tableOffset = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  file += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  file += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${tableOffset}\n%%EOF\n`;
  return new TextEncoder().encode(file);
}
