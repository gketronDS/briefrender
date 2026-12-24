// Relationships link package parts: a slide names its layout, charts and
// images by relationship id (`rId3`), and the slide's `.rels` part maps each
// id to a target part. Part names here are zip entry names, with no leading
// slash, while targets in `.rels` files are relative to the source part's
// folder or, with a leading slash, absolute (as Google Slides writes them).
import { posix } from 'node:path';
import type { Element } from '@xmldom/xmldom';
import { childElements, NS, parseXmlPart } from './xml.ts';
import type { PptxPackage } from './zip.ts';

const RELATIONSHIP_TYPE_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';

export const RELATIONSHIP_TYPES = {
  officeDocument: `${RELATIONSHIP_TYPE_BASE}officeDocument`,
  slide: `${RELATIONSHIP_TYPE_BASE}slide`,
  slideLayout: `${RELATIONSHIP_TYPE_BASE}slideLayout`,
  slideMaster: `${RELATIONSHIP_TYPE_BASE}slideMaster`,
  notesSlide: `${RELATIONSHIP_TYPE_BASE}notesSlide`,
  chart: `${RELATIONSHIP_TYPE_BASE}chart`,
  image: `${RELATIONSHIP_TYPE_BASE}image`,
} as const;

export interface Relationship {
  id: string;
  type: string;
  // The resolved part name, or null for an external target (a web link).
  target: string | null;
  external: boolean;
}

// The `.rels` part that holds a part's relationships: `ppt/slides/slide1.xml`
// gives `ppt/slides/_rels/slide1.xml.rels`, and the package itself (`''`)
// gives `_rels/.rels`.
export function relationshipsPartName(partName: string): string {
  const folder = posix.dirname(partName);
  const fileName = posix.basename(partName);
  const relsFileName = `_rels/${fileName}.rels`;
  return folder === '.' ? relsFileName : `${folder}/${relsFileName}`;
}

// Resolves a relationship target to a part name, as python-pptx does
// (`PackURI.from_rel_ref`: join with the source folder, then normalise).
// Resolving against `/` first means `..` can never climb above the package
// root, exactly like posixpath.abspath on python-pptx's `/`-rooted names.
export function resolveTarget(sourcePartName: string, target: string): string {
  const sourceFolder = posix.dirname(`/${sourcePartName}`);
  const joined = target.startsWith('/') ? target : posix.join(sourceFolder, target);
  const normalised = posix.normalize(joined);
  return normalised.replace(/^\/+/, '');
}

export function readRelationships(pkg: PptxPackage, sourcePartName: string): Relationship[] {
  const relsPartName = relationshipsPartName(sourcePartName);
  if (!pkg.parts.has(relsPartName)) {
    return [];
  }
  const document = parseXmlPart(pkg, relsPartName);
  const root = document.documentElement;
  if (root === null) {
    return [];
  }
  return childElements(root, NS.rels, 'Relationship').map((element) => toRelationship(element, sourcePartName));
}

function toRelationship(element: Element, sourcePartName: string): Relationship {
  const external = element.getAttribute('TargetMode') === 'External';
  const rawTarget = element.getAttribute('Target') ?? '';
  const target = external ? null : resolveTarget(sourcePartName, rawTarget);
  return {
    id: element.getAttribute('Id') ?? '',
    type: element.getAttribute('Type') ?? '',
    target,
    external,
  };
}
