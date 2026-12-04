import { expect } from 'chai'
import { render } from '@testing-library/react'

import { DsNavOverleafLogo } from '@/shared/components/sidebar/ds-nav-overleaf-logo'
import { SplitTestProvider } from '@/shared/context/split-test-context'
import { UserSettingsProvider } from '@/shared/context/user-settings-context'

const renderLogo = () =>
  render(
    <SplitTestProvider>
      <UserSettingsProvider>
        <DsNavOverleafLogo />
      </UserSettingsProvider>
    </SplitTestProvider>
  )

describe('<DsNavOverleafLogo />', function () {
  afterEach(function () {
    window.metaAttributesCache.delete('ol-navbar')
  })

  it('shows the custom header logo of the active theme (OVERLEAF_HEADER_IMAGE_URL_DARK in the default dark theme) when set', function () {
    window.metaAttributesCache.set('ol-navbar', {
      customLogo: '/branding/logo.svg',
      customLogoDark: '/branding/logo-white.svg',
    })
    const { container } = renderLogo()
    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).to.equal('/branding/logo-white.svg')
  })

  it("shows Overleaf's logo by default", function () {
    const { container } = renderLogo()
    const img = container.querySelector('img')
    expect(img?.getAttribute('alt')).to.equal(
      'Overleaf, A Digital Science Solution'
    )
  })
})
