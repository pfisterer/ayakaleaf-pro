import { describe, expect, it } from 'vitest'
import Path from 'node:path'
import { fileURLToPath } from 'node:url'
import pug from 'pug'

const faviconsView = Path.join(
  Path.dirname(fileURLToPath(import.meta.url)),
  '../../../../app/views/_favicons.pug'
)

function renderFavicons(nav) {
  const html = pug.renderFile(faviconsView, {
    settings: { nav },
    buildBaseAssetPath: () => '/',
  })
  return Array.from(html.matchAll(/<link ([^>]*)>/g), match =>
    Object.fromEntries(
      Array.from(match[1].matchAll(/([\w-]+)="([^"]*)"/g), attr => [
        attr[1],
        attr[2],
      ])
    )
  )
}

describe('_favicons.pug', function () {
  it("links Overleaf's favicons by default", function () {
    const links = renderFavicons({})
    expect(links.map(link => link.href)).to.deep.equal([
      '/favicon-32x32.png',
      '/favicon-16x16.png',
      '/favicon.svg',
      '/apple-touch-icon.png',
      '/mask-favicon.svg',
    ])
  })

  it('links the custom favicons instead of Overleaf’s (OVERLEAF_FAVICON_URL, OVERLEAF_FAVICON_PNG_URL, OVERLEAF_APPLE_TOUCH_ICON_URL)', function () {
    const links = renderFavicons({
      favicon: '/branding/icon.svg',
      favicon_png: '/branding/icon-32.png',
      apple_touch_icon: '/branding/icon-180.png',
    })
    expect(links).to.deep.equal([
      {
        rel: 'icon',
        sizes: '32x32',
        href: '/branding/icon-32.png',
        type: 'image/png',
      },
      { rel: 'icon', href: '/branding/icon.svg', type: 'image/svg+xml' },
      { rel: 'apple-touch-icon', href: '/branding/icon-180.png' },
    ])
  })

  it('marks only an SVG favicon as SVG', function () {
    const links = renderFavicons({ favicon: '/branding/icon.ico?v=2' })
    expect(links).to.deep.equal([
      { rel: 'icon', href: '/branding/icon.ico?v=2' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
    ])
  })

  it('keeps Overleaf’s apple touch icon when only a PNG favicon is set', function () {
    const links = renderFavicons({ favicon_png: '/branding/icon-32.png' })
    expect(links.map(link => link.href)).to.deep.equal([
      '/branding/icon-32.png',
      '/apple-touch-icon.png',
    ])
  })
})
