// Homepage: the Elementor page of the original site, with every product grid/slider rebuilt from the database.
import { templateFile } from './files.js';
import { readFile } from 'node:fs/promises';
import { query } from '../db.js';
import { categories, productsByIds, setting } from './data.js';
import { productCard } from './product-card.js';
import { descendants } from './catalog.js';
import { elementEnd } from './dom.js';
import { esc } from './html.js';

const json = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
let source;
const page = async () => (source ??= await readFile(templateFile('home.main.html'), 'utf8'));
const unquote = (s) => s.replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/** Products for a widget config: { categories: "12,34", limit, orderby, order, data_source } — like the theme's WC query */
export async function widgetProducts(cfg) {
  const cats = await categories();
  const catIds = String(cfg.categories || '').split(',').map(Number).filter(Boolean).flatMap((id) => descendants(cats, id));
  const limit = Math.max(1, Math.min(60, Number(cfg.limit) || 8));
  const params = [];
  let where = `p.status = 'publish' and p.online_visible and p.stock_status <> 'outofstock' and p.catalog_visibility in ('visible','catalog')`;
  if (catIds.length) { params.push(catIds); where += ` and exists (select 1 from product_categories pc where pc.product_id = p.id and pc.category_id = any($${params.length}::int[]))`; }
  if (cfg.data_source === 'featured') where += ' and p.featured';
  if (cfg.data_source === 'sale') where += ' and p.sale_price is not null';
  const order = cfg.data_source === 'best_selling' ? 'p.total_sales desc, p.id desc'
    : cfg.data_source === 'top_rated' ? 'p.average_rating desc, p.id desc'
    : cfg.orderby === 'title' ? `p.name ${cfg.order === 'ASC' ? 'asc' : 'desc'}`
    : `p.created_at ${cfg.order === 'ASC' ? 'asc' : 'desc'}, p.id ${cfg.order === 'ASC' ? 'asc' : 'desc'}`;
  const rows = await query(`select p.id from products p where ${where} order by ${order} limit ${limit}`, params);
  return productsByIds(rows.map((r) => r.id));
}

/** Rebuilds the cards inside a products-wrap element, keeping its exact surrounding whitespace */
export function fillGrid(html, start, products, { slider, images }) {
  const end = elementEnd(html, start);
  const block = html.slice(start, end);
  const open = block.slice(0, block.indexOf('>') + 1);
  const inner = block.slice(open.length, block.length - '</div>'.length);
  const lastCard = inner.lastIndexOf('</div>\t \n</div>\n');
  const tail = lastCard >= 0 ? inner.slice(lastCard + '</div>\t \n</div>\n'.length) : inner.replace(/^\s*\n\n/, '');
  const head = inner.slice(0, inner.indexOf('\n<div class="') >= 0 ? inner.indexOf('\n<div class="') : inner.length);
  const cards = products.map((p, i) => productCard(p, { position: i, columns: 4, images, currentUrl: '/', slide: slider })).join('');
  return html.slice(0, start) + open + head + cards + tail + '</div>' + html.slice(end);
}

// The hero slider was misconfigured in WordPress (1.5 slides shown, constantly sliding, image on half the slide),
// so it mostly showed white space: one full-width banner at a time, changing every 5 seconds.
const HERO_FIX = `<style>
.pls-home-slides .pls-slide{position:relative;overflow:hidden}
.pls-home-slides .pls-slide-inner{position:static}
.pls-home-slides .pls-slide-image{position:absolute!important;inset:0!important;width:100%!important;max-width:none!important;height:100%!important;margin:0!important;background-size:contain!important;background-position:center!important;background-color:#fff;z-index:0}
.elementor-widget-pls-home-slides .pls-home-slides .swiper-slide .pls-slide-content{position:absolute!important;left:16px!important;right:auto!important;bottom:16px!important;top:auto!important;height:auto!important;min-height:0!important;width:auto!important;max-width:none!important;margin:0!important;padding:0!important;transform:none!important;display:flex!important;justify-content:flex-start!important;align-items:flex-end!important;z-index:2}
@media (min-width:768px){.elementor-widget-pls-home-slides .pls-home-slides .swiper-slide .pls-slide-content{left:32px!important;bottom:28px!important}}
.pls-home-slides .pls-slide-content-bottom,.pls-home-slides .pls-slide-button{position:static!important;margin:0!important;transform:none!important;text-align:center!important;width:100%!important}
</style>`;
function fixHero(html) {
  return html
    .replace(/&quot;slider_autoplay_delay&quot;:\d+/, '&quot;slider_autoplay_delay&quot;:5000')
    .replace(/&quot;slider_autoplay_speed&quot;:\d+/, '&quot;slider_autoplay_speed&quot;:600')
    .replace(/&quot;slides_to_show&quot;:[\d.]+/, '&quot;slides_to_show&quot;:1')
    .replace(/&quot;slider_centered&quot;:true/, '&quot;slider_centered&quot;:false')
    .replace('<div class="elementor-widget-container">\n\t\t\t\t\t<div id="pls-home-slides-', `<div class="elementor-widget-container">${HERO_FIX}\n\t\t\t\t\t<div id="pls-home-slides-`);
}

// Category tabs (Perfumes: Men Gift Sets, Women Gift Sets, Men, Women…): on phones they did not fit and the last
// ones were cut off. They now scroll sideways, with arrows shown only when some tabs are hidden.
const TABS_SCROLL = `<style>
.nav-tabs-wrapper{position:relative;max-width:100%;min-width:0}
.nav-tabs-wrapper .nav-tabs{max-width:100%;flex-wrap:nowrap!important;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;scroll-behavior:smooth;-webkit-overflow-scrolling:touch}
.nav-tabs-wrapper .nav-tabs::-webkit-scrollbar{display:none}
.nav-tabs-wrapper .nav-tabs .nav-item{flex:0 0 auto;white-space:nowrap}
.pdr-tab-arrow{position:absolute;top:50%;transform:translateY(-50%);z-index:30;width:32px;height:32px;border-radius:50%;border:1px solid #e5e5e5;background:#fff;box-shadow:0 2px 6px rgba(0,0,0,.12);display:none;align-items:center;justify-content:center;padding:0;cursor:pointer;color:#1f1f1f;font-size:18px;line-height:1}
.pdr-tab-arrow.prev{left:-6px}.pdr-tab-arrow.next{right:-6px}
.pdr-tab-arrow.show{display:flex}
</style>
<script>
document.addEventListener('DOMContentLoaded',function(){
  document.querySelectorAll('.nav-tabs-wrapper').forEach(function(w){
    var ul=w.querySelector('.nav-tabs');if(!ul)return;
    var mk=function(c,t){var b=document.createElement('button');b.type='button';b.className='pdr-tab-arrow '+c;b.setAttribute('aria-label',c==='prev'?'Previous':'Next');b.innerHTML=t;w.appendChild(b);return b;};
    var prev=mk('prev','&#8249;'),next=mk('next','&#8250;');
    var update=function(){var max=ul.scrollWidth-ul.clientWidth;prev.classList.toggle('show',ul.scrollLeft>4);next.classList.toggle('show',max>4&&ul.scrollLeft<max-4);};
    prev.addEventListener('click',function(){ul.scrollLeft-=ul.clientWidth*0.7;});
    next.addEventListener('click',function(){ul.scrollLeft+=ul.clientWidth*0.7;});
    ul.addEventListener('scroll',update,{passive:true});window.addEventListener('resize',update);update();setTimeout(update,800);
  });
});
</script>`;

// ---------- Images editable from the dashboard (Website → Homepage) ----------
// Hero slides came from Elementor's CSS (desktop + phone image); not bundled with the function, so kept here.
const SLIDE_IMAGES = {
  fd7aa42: { image: '/wp-content/uploads/2025/09/IMG_7552.jpeg', mobile: '/wp-content/uploads/2025/09/IMG_7562.jpeg' },
  f7b0210: { image: '/wp-content/uploads/2025/09/IMG_7552.jpeg', mobile: '/wp-content/uploads/2025/09/IMG_7552.jpeg' },
};
const SLIDE_RE = /<div class="pls-slide swiper-slide elementor-repeater-item-(\w+)[^"]*"/g;
const BANNER_RE = /<div id="(pls-banner-\d+)" class="pls-element pls-banner/g;
const BUTTON_RE = /<a href="([^"]*)"([^>]*class="button btn-style-flat")>([^<]*)<\/a>/;
let defaultsCache;
/** The homepage's slides and banners as on the original site: { slides: [{key,image,mobile,link,button}], banners: [{key,image,link,label}] } */
export async function homeDefaults() {
  if (defaultsCache) return defaultsCache;
  const html = await page();
  const slides = [...html.matchAll(SLIDE_RE)].map((m) => {
    const a = html.slice(m.index, elementEnd(html, m.index)).match(BUTTON_RE);
    return { key: m[1], ...(SLIDE_IMAGES[m[1]] || { image: '', mobile: '' }), link: a ? unquote(a[1]) : '', button: a ? unquote(a[3]) : '' };
  });
  const banners = [...html.matchAll(BANNER_RE)].map((m) => {
    const block = html.slice(m.index, elementEnd(html, m.index));
    const a = block.match(BUTTON_RE);
    return { key: m[1], image: block.match(/<img[^>]*\ssrc="([^"]+)"/)?.[1] || '', link: a ? unquote(a[1]) : '', label: a ? unquote(a[3]) : '' };
  });
  // scrolling announcement bar ("Store Pickup Available · Save 10% with the code Poudre10 · …")
  const bar = html.match(/<div class="pls-marquee-items">([\s\S]*?)<\/div>\s*<div class="pls-marquee-items" aria-hidden="true">/);
  const marquee = bar ? [...bar[1].matchAll(/<span class="pls-marquee-item-text">([^<]*)<\/span>/g)].map((m) => unquote(m[1])) : [];
  return (defaultsCache = { slides, banners, marquee });
}

/** Slides (any number, in the saved order) and banner images / buttons chosen in the dashboard */
export function applyHomeImages(html, saved) {
  const attr = (s) => esc(s);
  if (Array.isArray(saved.slides) && saved.slides.length) {
    const starts = [...html.matchAll(SLIDE_RE)].map((m) => m.index);
    if (starts.length) {
      const first = starts[0];
      const last = elementEnd(html, starts[starts.length - 1]);
      const model = html.slice(first, elementEnd(html, first));
      const slides = saved.slides.filter((s) => s.image);
      const css = slides.map((s, i) => `.pdr-slide-${i} .pls-slide-image{background-image:url("${attr(s.image)}")!important}`
        + (s.mobile ? `@media(max-width:767px){.pdr-slide-${i} .pls-slide-image{background-image:url("${attr(s.mobile)}")!important}}` : '')).join('');
      const blocks = slides.map((s, i) => {
        let b = model.replace(/elementor-repeater-item-\w+/, `pdr-slide-${i}`);
        // seconds this slide stays on screen, chosen in the dashboard (Swiper reads it on each slide; default 5 s)
        const secs = Math.min(60, Math.max(1, Number(s.seconds) || 5));
        b = b.replace('<div class="pls-slide ', `<div data-swiper-autoplay="${Math.round(secs * 1000)}" class="pls-slide `);
        b = s.button
          ? b.replace(BUTTON_RE, (_, href, rest) => `<a href="${attr(s.link || '#')}"${rest}>${esc(s.button)}</a>`)
          : b.replace(/<div class="pls-slide-button pls-button">[\s\S]*?<\/div>/, '');
        return b;
      });
      html = html.slice(0, first) + blocks.join('\n\t\t\t\t\t') + html.slice(last);
      html = html.replace('<div id="pls-home-slides-', () => `<style>${css}</style><div id="pls-home-slides-`);
    }
  }
  // scrolling bar texts chosen in the dashboard (the theme repeats the list to loop: every copy is rewritten)
  const texts = (saved.marquee || []).map((t) => String(t || '').trim()).filter(Boolean);
  if (texts.length) {
    const items = texts.map((t) => `<div class="pls-marquee-item">\n<span class="pls-marquee-item-text">${esc(t)}</span>\n</div>\n<div class="pls-marquee-item-separator"></div> `).join('');
    let at = html.indexOf('<div class="pls-marquee-items"');
    while (at >= 0) {
      const end = elementEnd(html, at);
      const open = html.slice(at, html.indexOf('>', at) + 1);
      html = html.slice(0, at) + `${open}\n${items}</div>` + html.slice(end);
      at = html.indexOf('<div class="pls-marquee-items"', at + open.length + items.length);
    }
  }
  for (const b of saved.banners || []) {
    const at = html.indexOf(`<div id="${b.key}"`);
    if (at < 0 || !b.image) continue;
    const end = elementEnd(html, at);
    let block = html.slice(at, end)
      .replace(/<img([^>]*?)\ssrc="([^"]*)"([^>]*?)>/, (m, x, src, y) => (src === b.image ? m
        : `<img${x.replace(/\s(srcset|sizes)="[^"]*"/g, '')} src="${attr(b.image)}"${y.replace(/\s(srcset|sizes)="[^"]*"/g, '')}>`));
    block = b.label
      ? block.replace(BUTTON_RE, (_, href, rest) => `<a href="${attr(b.link || '#')}"${rest}>${esc(b.label)}</a>`)
      : block;
    html = html.slice(0, at) + block + html.slice(end);
  }
  return html;
}

export async function renderHome() {
  let html = fixHero(await page());
  html = applyHomeImages(html, await setting('homepage', {}));
  html = html.replace('<main', `${TABS_SCROLL}<main`);
  const overrides = (await setting('homepage', {})).sections || [];
  const images = { count: 0 };
  // every tabs widget: the active pane shows the first tab's products
  const widgets = [...html.matchAll(/<div id="pls-products-tabs-\d+" class="[^"]*">/g)].map((m) => m.index);
  for (let w = widgets.length - 1; w >= 0; w--) {
    const ws = widgets[w];
    const we = elementEnd(html, ws);
    const seg = html.slice(ws, we);
    const attr = seg.match(/<li class="nav-item"\s+data-attribute="([^"]+)"/);
    if (!attr) continue;
    let cfg = JSON.parse(unquote(attr[1]));
    const ov = overrides[w]?.tabs?.[0];
    if (ov) cfg = { ...cfg, ...ov };
    const gridAt = seg.indexOf('<div class="products products-wrap');
    if (gridAt < 0) continue;
    const products = await widgetProducts(cfg);
    const newSeg = fillGrid(seg, gridAt, products, { slider: cfg.layout === 'slider', images });
    html = html.slice(0, ws) + newSeg + html.slice(we);
  }
  return html;
}

/** AJAX tab switch (pls_category_tab_product): returns the grid HTML of a tab */
export async function categoryTabHtml(cfg) {
  const products = await widgetProducts(cfg);
  const images = { count: 99 };
  const cards = products.map((p, i) => productCard(p, { position: i, columns: 4, images, currentUrl: '/', slide: cfg.layout === 'slider' })).join('');
  if (cfg.layout === 'slider') {
    return `<div class="woocommerce columns-4 ">\t<div id="" class="pls-slider swiper row">\n\t\t<div class="products products-wrap product-style-5  grid-view swiper-wrapper slider-col-xl- slider-col-lg- slider-col-md- slider-col- has-quick-shop pls-variation-on-hover"  >\n\n${cards}\t\t</div>\n\t</div>\n</div>`;
  }
  return `<div class="woocommerce columns-4 ">\t<div class="products products-wrap product-style-5  row grid-view grid-col-xl-4 grid-col-lg-3 grid-col-md-3 grid-col-2 has-quick-shop pls-variation-on-hover">\n\n${cards}</div>\n</div>`;
}

export { json };
