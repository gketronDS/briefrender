// The presentation part: which slides the deck has, in what order, and the
// slide size. Mirrors what python-pptx gives the reference through
// `prs.slides` and `prs.slide_width`/`prs.slide_height` (dp:195-197).
import type { Element } from '@xmldom/xmldom';
import { DeckReadError } from '../errors.ts';
import { readRelationships, relationshipsPartName, RELATIONSHIP_TYPES } from './relationships.ts';
import type { Relationship } from './relationships.ts';
import { childElements, firstChildElement, NS, parseXmlPart } from './xml.ts';
import type { PptxPackage } from './zip.ts';

export interface PresentationInfo {
  partName: string;
  // Slide size in EMU (914400 per inch), or null when p:sldSz is absent.
  slideWidthEmu: number | null;
  slideHeightEmu: number | null;
  // Slide part names in presentation order (p:sldIdLst), hidden slides included.
  slidePartNames: string[];
}

export function readPresentation(pkg: PptxPackage): PresentationInfo {
  const partName = findPresentationPartName(pkg);
  const document = parseXmlPart(pkg, partName);
  const root = document.documentElement;
  if (root === null) {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partName}: no root element`);
  }
  // A package whose main part is something else (a Word document renamed
  // .pptx, say) is refused, as the reference refuses it, rather than read
  // as a deck with no slides.
  const isPresentation = root.namespaceURI === NS.p && root.localName === 'presentation';
  if (!isPresentation) {
    throw new DeckReadError('unsupported_content', 'Invalid PPTX file: the main part is not a presentation');
  }

  const slideSize = firstChildElement(root, NS.p, 'sldSz');
  const slideWidthEmu = readEmuAttribute(slideSize, 'cx', partName);
  const slideHeightEmu = readEmuAttribute(slideSize, 'cy', partName);
  const slidePartNames = readSlidePartNames(pkg, root, partName);

  return { partName, slideWidthEmu, slideHeightEmu, slidePartNames };
}

// The package's officeDocument relationship points at the presentation part,
// normally `ppt/presentation.xml`.
function findPresentationPartName(pkg: PptxPackage): string {
  const packageRelationships = readRelationships(pkg, '');
  const officeDocument = packageRelationships.find((relationship) => relationship.type === RELATIONSHIP_TYPES.officeDocument);
  if (officeDocument === undefined || officeDocument.target === null) {
    throw new DeckReadError('missing_part', `Missing part: _rels/.rels has no officeDocument relationship to the presentation part`);
  }
  requirePart(pkg, officeDocument.target, 'the presentation part');
  return officeDocument.target;
}

// Each p:sldId names its slide by relationship id; the order of p:sldId
// elements, not the slide file names, is the slide order.
function readSlidePartNames(pkg: PptxPackage, root: Element, partName: string): string[] {
  const slideIdList = firstChildElement(root, NS.p, 'sldIdLst');
  if (slideIdList === null) {
    return [];
  }
  const relationshipsById = new Map<string, Relationship>();
  for (const relationship of readRelationships(pkg, partName)) {
    relationshipsById.set(relationship.id, relationship);
  }

  const slideIds = childElements(slideIdList, NS.p, 'sldId');
  return slideIds.map((slideId, index) => {
    const slideNumber = index + 1;
    const relationshipId = slideId.getAttributeNS(NS.r, 'id') ?? '';
    const relationship = relationshipsById.get(relationshipId);
    if (relationship === undefined || relationship.target === null) {
      throw new DeckReadError(
        'missing_part',
        `Missing part: slide ${slideNumber} (${relationshipId}) has no target in ${relationshipsPartName(partName)}`,
      );
    }
    requirePart(pkg, relationship.target, `slide ${slideNumber}`);
    return relationship.target;
  });
}

// python-pptx drops relationships to parts that are absent from the zip, and
// the reference then fails on the slide; here that is a missing_part error.
function requirePart(pkg: PptxPackage, partName: string, description: string): void {
  if (!pkg.parts.has(partName)) {
    throw new DeckReadError('missing_part', `Missing part ${partName} (${description})`);
  }
}

function readEmuAttribute(element: Element | null, attributeName: string, partName: string): number | null {
  if (element === null) {
    return null;
  }
  const rawValue = element.getAttribute(attributeName);
  if (rawValue === null) {
    return null;
  }
  if (!/^-?\d+$/.test(rawValue)) {
    throw new DeckReadError('invalid_xml', `Invalid XML in ${partName}: p:sldSz ${attributeName}="${rawValue}" is not an integer`);
  }
  return Number.parseInt(rawValue, 10);
}
