import { expect } from 'chai'
import { render } from '@testing-library/react'

import HeaderLogoOrTitle from '@/shared/components/navbar/header-logo-or-title'

describe('<HeaderLogoOrTitle />', function () {
  it('aligns a custom logo and the title at their bottom', function () {
    const { container } = render(
      <HeaderLogoOrTitle customLogo="/branding/logo.svg" title="My Overleaf" />
    )
    const brand = container.querySelector('a.navbar-brand')
    expect(brand?.classList.contains('navbar-brand-logo-and-title')).to.equal(
      true
    )
    const logo = container.querySelector('.navbar-logo') as HTMLElement
    expect(logo.style.backgroundImage).to.include('/branding/logo.svg')
    expect(container.querySelector('.navbar-title')?.textContent).to.equal(
      'My Overleaf'
    )
  })

  it('keeps the default layout for a title without a custom logo', function () {
    const { container } = render(<HeaderLogoOrTitle title="My Overleaf" />)
    const brand = container.querySelector('a.navbar-brand')
    expect(brand?.classList.contains('navbar-brand-logo-and-title')).to.equal(
      false
    )
    expect(container.querySelector('.navbar-logo')).to.equal(null)
  })

  it('keeps the default layout for a custom logo without a title', function () {
    const { container } = render(
      <HeaderLogoOrTitle customLogo="/branding/logo.svg" />
    )
    const brand = container.querySelector('a.navbar-brand')
    expect(brand?.classList.contains('navbar-brand-logo-and-title')).to.equal(
      false
    )
    expect(container.querySelector('.navbar-title')).to.equal(null)
  })
})
