import { icons } from "./icons.js";

export function glyph(name) {
  const paths = {
    history: "M3 12a9 9 0 1 0 3-6.7L3 8m0-5v5h5m4-1v5l3 2",
    flow: "M5 7a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm14 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM8 4h8a4 4 0 0 1 0 8H8a4 4 0 0 0 0 8h8",
    collapse: "M3 5h18v14H3zM9 5v14m7-10-3 3 3 3",
    expand: "M3 5h18v14H3zM9 5v14m4-10 3 3-3 3",
    arrow: "m8 5 7 7-7 7",
    budget: "M3 12a9 9 0 1 0 9-9v9h9M3 9a8 8 0 0 1 6-6",
    wallet: "M20 7H5a2 2 0 0 1 0-4h12v4M3 5v13a2 2 0 0 0 2 2h15V7m0 4h-5v5h5",
    calendar: "M3 5h18v16H3zM7 3v4m10-4v4M3 10h18m-13 5h2m4 0h2",
    rise: "M3 17l6-6 4 4 8-9M14 6h7v7",
    menu: "M3 6h18M3 12h18M3 18h18",
  };
  return paths[name] ? `<svg width="19" height="19" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>` : icons[name] || "";
}

export const brand = `<svg class="ledger-mark" width="34" height="34" viewBox="0 0 36 36" aria-hidden="true">
  <rect width="36" height="36" rx="11" fill="#b7f4cf"/><path fill="#12483e" d="M8 10h5v14l-5 3zm8-3h5v14l-5 3zm8 6h5v8l-5 3z"/><path d="M13 27l8-4 8 2-8 4z" fill="#318671"/>
</svg>`;

// A decorative contour illustration, kept separate from the data charts.
export const contours = `<svg class="contours" aria-hidden="true" viewBox="0 0 640 310" preserveAspectRatio="none" fill="none">
  ${Array.from({length:38}, (_,i) => `<path stroke="currentColor" stroke-width="1.1" opacity="${(0.3 + i / 66).toFixed(2)}" d="M-32 ${321-i*2} C128 ${272-i*4.8} 203 ${395-i*7} 335 ${210-i*3.8} S495 ${34+i*6.2} 690 ${36+i*2.9}"/>`).join("")}
</svg>`;
