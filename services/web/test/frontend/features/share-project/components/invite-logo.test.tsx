import { expect } from 'chai'
import { render } from '@testing-library/react'
import getMeta from '@/utils/meta'

import Invite from '@/features/share-project/invite'
import InviteNotValid from '@/features/share-project/invite-not-valid'

describe('Invite pages: logo', function () {
  afterEach(function () {
    delete getMeta('ol-ExposedSettings').editorLogoUrl
  })

  it('shows the editor logo (OVERLEAF_EDITOR_LOGO_URL) when set', function () {
    Object.assign(getMeta('ol-ExposedSettings'), {
      appName: 'My Overleaf',
      editorLogoUrl: '/branding/icon.svg',
    })
    const { container } = render(
      <Invite
        projectName="Project"
        email="user@example.com"
        submitHandler={() => {}}
      />
    )
    const img = container.querySelector('.project-join-container img')
    expect(img?.getAttribute('src')).to.equal('/branding/icon.svg')
    expect(img?.getAttribute('alt')).to.equal('My Overleaf')
  })

  it("shows Overleaf's logo by default", function () {
    const { container } = render(
      <Invite
        projectName="Project"
        email="user@example.com"
        submitHandler={() => {}}
      />
    )
    const img = container.querySelector('.project-join-container img')
    expect(img?.getAttribute('src')).to.not.equal('/branding/icon.svg')
  })

  it('shows the editor logo on the page of an invalid invite', function () {
    Object.assign(getMeta('ol-ExposedSettings'), {
      editorLogoUrl: '/branding/icon.svg',
    })
    const { container } = render(<InviteNotValid />)
    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).to.equal('/branding/icon.svg')
  })
})
