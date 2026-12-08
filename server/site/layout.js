// Fills a page skeleton (header, menus, footer, scripts) around the rendered main content.
import { templateFile } from './files.js';
import { readFile } from 'node:fs/promises';
import { fill, esc } from './html.js';
import { categories, menus, cached, setting } from './data.js';
import { renderMenu, renderCategorySelect } from './menus.js';
import { visitorVars } from './visitor.js';

const skeletons = new Map();
export async function skeleton(name) {
  if (!skeletons.has(name)) skeletons.set(name, await readFile(templateFile(`${name}.html`), 'utf8'));
  return skeletons.get(name);
}

let popupBlock;
// the search popup's product row was a frozen copy of the old site (the same 4 products for everyone, no photos):
// it now shows the shop's real best sellers with their photos, refreshed every 10 minutes
async function searchPopupBlock() {
  if (popupBlock === undefined) popupBlock = await readFile(templateFile('search_popup_block.html'), 'utf8').catch(() => '');
  if (!popupBlock) return '';
  return cached('search-popup-products', 600000, async () => {
    try {
      const { widgetProducts, fillGrid } = await import('./home.js');
      const products = (await widgetProducts({ data_source: 'best_selling', limit: 8 })).filter((p) => (typeof p.images === 'string' ? JSON.parse(p.images) : p.images || []).length);
      const at = popupBlock.indexOf('<div class="products products-wrap');
      if (!products.length || at < 0) return '';
      return fillGrid(popupBlock, at, products, { slider: true, images: { count: 99 } }).replace('<h2>Recently Viewed Products</h2>', '<h2>Best Sellers</h2>');
    } catch (e) {
      console.error('search popup products', e.message);
      return ''; // better nothing than placeholders
    }
  });
}

/**
 * page: { template, title, main, bodyClass, headerClass, head, path, menuCtx }
 */
export async function renderPage(page) {
  const [tpl, menuSets, cats] = await Promise.all([skeleton(page.template), menus(), categories()]);
  const ctx = page.menuCtx || null;
  const key = ctx ? null : 'menus-default';
  const menusHtml = key
    ? await cached(key, 30000, async () => buildMenus(menuSets, cats, null))
    : buildMenus(menuSets, cats, ctx);
  let selects = 0;
  let html = fill(withMobileCart(tpl), {
    title: `${esc(page.title)} &#8211; Poudre Beauty`,
    head: page.head || '',
    body_class: page.bodyClass,
    header_class: page.headerClass || 'pls-site-header pls-header-2 pls-header-icon-2 header-sticky',
    ...menusHtml,
    search_popup_block: await searchPopupBlock(),
    main: page.main,
    path: esc(page.path || '/'),
    ...(page.c ? await visitorVars(page.c) : {}),
    ...(page.vars || {}),
  });
  // each search form gets its own select id, like WordPress
  html = html.replace(/<!--@search_categories-->/g, () => menusHtml.search_categories.replace("id='product-cat-1'", `id='product-cat-${++selects}'`));
  // Lebanon has no postcodes in practice: WooCommerce only hid "State", so checkout blocked customers on
  // "Please enter a valid postal code". The postcode is now optional and hidden for LB (cart & checkout settings).
  html = html.replaceAll(LB_LOCALE, LB_LOCALE_FIXED);
  html = await withSiteExtras(html);
  return /variations_form|has-quick-shop/.test(html) ? withVariationScripts(html) : html;
}

/** Menu items linking to a category hidden from the website are left out (with their sub-items) */
function withoutHidden(items, hidden) {
  return items.filter((it) => !(it.type === 'product_cat' && hidden.has(Number(it.object_id))))
    .map((it) => (it.children?.length ? { ...it, children: withoutHidden(it.children, hidden) } : it));
}

/** A sub-category switched "on the website" in the dashboard shows in its parent's drop-down menu even if the old
 *  WordPress menu did not list it (only under items that already have a drop-down). */
function withNewCategories(items, cats) {
  const byId = new Map(cats.map((c) => [c.id, c]));
  const url = (c) => { const path = []; for (let x = c, n = 0; x && n < 10; x = byId.get(x.parent_id), n++) path.unshift(x.slug); return `/product-category/${path.join('/')}/`; };
  const walk = (list) => list.map((it) => {
    if (!it.children?.length) return it;
    const children = walk(it.children);
    if (it.type === 'product_cat') {
      const listed = new Set(children.filter((ch) => ch.type === 'product_cat').map((ch) => Number(ch.object_id)));
      const titles = new Set(children.map((ch) => String(ch.title).trim().toLowerCase()));
      for (const c of cats) {
        if (c.parent_id !== Number(it.object_id) || !c.visible || listed.has(c.id) || titles.has(c.name.trim().toLowerCase()) || !c.total_count) continue;
        children.push({ id: `cat-${c.id}`, url: url(c), type: 'product_cat', title: c.name, object_id: c.id, children: [] });
      }
    }
    return { ...it, children };
  });
  return walk(items);
}

function buildMenus(allMenuSets, cats, ctx) {
  const hidden = new Set(cats.filter((c) => !c.visible).map((c) => c.id));
  const menuSets = Object.fromEntries(Object.entries(allMenuSets).map(([k, v]) => [k, withNewCategories(hidden.size ? withoutHidden(v, hidden) : v, cats)]));
  return {
    menu_topbar: renderMenu(menuSets['topbar-menu'] || [], { id: 'menu-topbar-menu', className: 'menu', style: 'plain', ctx }),
    menu_primary: renderMenu(menuSets.primary || [], { id: 'menu-primary-menu', className: 'menu', ctx }),
    menu_mobile: renderMenu(menuSets.primary || [], { id: 'menu-primary-menu-1', className: 'mobile-main-menu', style: 'mobile', ctx }),
    menu_mobile_categories: renderMenu(menuSets.primary || [], { id: 'menu-primary-menu-2', className: 'mobile-main-menu', style: 'mobile', ctx }),
    search_categories: renderCategorySelect(cats),
  };
}

// WooCommerce variation scripts (choosing an option swaps photo, price and stock; quick shop on product cards).
// WordPress only printed them on product-with-options pages; the captured skeletons do not all have them.
let variationParts;
const NO_JS = "c = c.replace(/woocommerce-no-js/, 'woocommerce-js');\n\t\t\tdocument.body.className = c;\n\t\t})();\n\t</script>";
async function withVariationScripts(html) {
  if (html.includes('add-to-cart-variation.min.js')) return html;
  variationParts ??= await Promise.all(['variation_tmpl.html', 'variation_scripts.html'].map((f) => readFile(templateFile(f), 'utf8')));
  const [tmpl, scripts] = variationParts;
  return html.replace(NO_JS, () => `${NO_JS}\n${tmpl}`)
    .replace(/(<script id="popup-maker-site-js" src="[^"]*"><\/script>)/, (m) => `${m}\n${scripts}`);
}


// The theme's phone header only had search + account: the cart icon (with its counter) is added next to them,
// same markup as the desktop one so the theme's mini cart opens the same way.
const MOBILE_END = '\t</div>\t</div>\n</div>\t\t\t<!-- End Mobile Header-->';
const MOBILE_CART = `\n<div class="pls-header-cart pls-cart-icon-1 pdr-mobile-cart">\n\t<a href="/cart/" aria-label="Header Cart">\t\t\n\t\t\t\t<div class="pls-header-cart-icon">\n\t\t\t\t\t<!--@cart_count-->\n\t\t\t\t</div>\n\t</a>\t\n</div>`;
const withMobileCart = (tpl) => (tpl.includes(MOBILE_END) && !tpl.includes('pdr-mobile-cart')
  ? tpl.replace(MOBILE_END, `\t</div>${MOBILE_CART}\t</div>\n</div>\t\t\t<!-- End Mobile Header-->`)
  : tpl);

// wcSettings.countries.LB.locale (URL-encoded JSON inside the page): + postcode optional & hidden
const LB_LOCALE = '%22LB%22%3A%7B%22allowBilling%22%3Atrue%2C%22allowShipping%22%3Atrue%2C%22states%22%3A%5B%5D%2C%22locale%22%3A%7B%22state%22%3A%7B%22required%22%3Afalse%2C%22hidden%22%3Atrue%7D%7D%7D';
const LB_LOCALE_FIXED = '%22LB%22%3A%7B%22allowBilling%22%3Atrue%2C%22allowShipping%22%3Atrue%2C%22states%22%3A%5B%5D%2C%22locale%22%3A%7B%22state%22%3A%7B%22required%22%3Afalse%2C%22hidden%22%3Atrue%7D%2C%22postcode%22%3A%7B%22required%22%3Afalse%2C%22hidden%22%3Atrue%7D%7D%7D';

// Visitors: the shop's own Popup Maker pop-up "Subscribe and get 10% off" (Promocode: POUDRE10) only opened on a
// click no button triggered, so nobody saw it. It now opens by itself once; closing it sets the plugin's own
// 1-month cookie. Phones: the Instagram icon of the top bar sits on the right.
let siteExtrasTpl;
// Pop-up texts: changed on the dashboard's Homepage page; a text left empty goes back to this one
export const POPUP_TEXTS = {
  kicker: 'Welcome to Poudré',
  title: 'Get 10% off',
  text: 'Sign up for early sale access, new arrivals, and get promo code.',
  button: 'Get my code',
  thanks: 'Thank you for signing up! Use this code at checkout:',
  shop: 'Start shopping',
  note: '10% off your order at poudrebeauty.com',
};
async function withSiteExtras(html) {
  siteExtrasTpl ??= await readFile(templateFile('site-extras.html'), 'utf8');
  const texts = await setting('popup', {});
  const extras = siteExtrasTpl.replace(/%%popup_(\w+)%%/g, (_, k) => esc(String(texts[k] || '').trim() || POPUP_TEXTS[k]));
  return html
    // the theme's empty "Sign up and get 10% off" block (About page) gets the same sign-up form
    .replace(/<div class="pls-element pls-newsletter overlay-form ">\s*<\/div>/g, () => `<div class="pls-element pls-newsletter overlay-form "><form class="pdr-nl" data-source="page" novalidate><input type="email" name="email" placeholder="Your email address" autocomplete="email" aria-label="Email address" required /><label class="pdr-nl-dob"><span>Date of birth <i>(optional — 20% off on your birthday)</i></span><input type="date" name="date_of_birth" autocomplete="bday" /></label><button type="submit">Sign up</button><div class="pdr-nl-err" aria-live="polite"></div></form></div>`)
    .replace('</body>', () => `${extras}\n</body>`);
}
