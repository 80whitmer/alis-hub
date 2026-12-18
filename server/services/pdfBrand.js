/**
 * Shared ALIS brand pieces for the Playwright-rendered PDFs (wellness,
 * audit history, account health). Source of truth is the
 * marketing:alis-brand-guidelines skill (2026): Onyx/White/Slate base,
 * Skyline (#2F8FFF) replaces the superseded Glacier (#56A5C9) for links and
 * cool accents, Fuego gradient for the single accent bar, Lexend Exa type,
 * and the horizontal logo scaled from its true 1970x928 ratio.
 */
const fs = require('fs');
const path = require('path');

const COLORS = {
  onyx: '#000000',
  slate: '#6d6e71',
  amber: '#f06022',
  skyline: '#2f8fff',
};

const LOGO_PATH = path.join(__dirname, '..', 'assets', 'brand', 'alis-logo-light-bg-horizontal.png');
const LOGO_RATIO = 1970 / 928;

let logoUri = null;
function logoDataUri() {
  if (logoUri === null) {
    try {
      logoUri = `data:image/png;base64,${fs.readFileSync(LOGO_PATH).toString('base64')}`;
    } catch {
      logoUri = '';
    }
  }
  return logoUri;
}

const BRAND_CSS = `
  .brand-header { margin: 0 0 14px; }
  .brand-header img { display: block; margin: 0 0 8px; }
  .brand-bar { height: 3px; background: linear-gradient(90deg, #ec4303, #f06022, #fbb219); }
`;

function brandHeaderHtml(height = 30) {
  const uri = logoDataUri();
  if (!uri) return '<div class="brand-header"><div class="brand-bar"></div></div>';
  const width = (height * LOGO_RATIO).toFixed(1);
  return `<div class="brand-header"><img src="${uri}" alt="alis" style="height:${height}px;width:${width}px"><div class="brand-bar"></div></div>`;
}

module.exports = { COLORS, BRAND_CSS, brandHeaderHtml };
