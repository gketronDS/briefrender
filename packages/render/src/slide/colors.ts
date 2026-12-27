// Arithmetic on #RRGGBB colours.

function channelsOf(color: string): number[] {
  return [1, 3, 5].map((start) => Number.parseInt(color.slice(start, start + 2), 16));
}

// `share` of `added` mixed into `base`.
export function mixColors(base: string, added: string, share: number): string {
  const addedChannels = channelsOf(added);
  const mixedChannels = channelsOf(base).map((channel, index) => {
    const mixed = Math.round(channel * (1 - share) + (addedChannels[index] ?? 0) * share);
    return mixed.toString(16).padStart(2, '0');
  });
  return `#${mixedChannels.join('')}`;
}

// How bright a colour looks, 0 (black) to 1 (white): WCAG 2's relative luminance.
function luminance(color: string): number {
  const [red = 0, green = 0, blue = 0] = channelsOf(color).map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

// WCAG 2's contrast ratio: 1 for equal colours, 21 for black on white.
export function contrastRatio(first: string, second: string): number {
  const luminances = [luminance(first), luminance(second)];
  return (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
}
