import { v4 as uuid } from 'uuid'
import { adminUserInfo } from '../../../helpers/adminTools'
import { expectOwnAuditEntry } from '../../../helpers/auditLog'
import { login } from '../../../helpers/login'
import { projectName } from '../../../helpers/project'
import { postWithCsrf } from '../../../helpers/request'
import {
  createTemplatesToken,
  MAIN_TEX,
  makeZip,
  PDF,
  publishTemplateVersion,
  requestTemplatesToken,
} from '../../../helpers/templatePublish'
import {
  getTemplate,
  openAsTemplate,
  requestTemplateRoute,
} from '../../../helpers/templates'
import { ADMIN_EMAIL, ensureUserExists } from '../../../helpers/users'

// The publish API: CI of a template repository uploads a zip and PDF it built itself as the next version of a template, with a token of scope templates of an admin or the templates user. No project, no compile.

const user = `user-${uuid()}@example.com`
const zip = makeZip([
  { name: 'main.tex', data: MAIN_TEX },
  { name: 'chapters/intro.tex', data: 'Intro' },
])

let adminToken: string

function setAdmin(email: string, isAdmin: boolean) {
  login(ADMIN_EMAIL)
  adminUserInfo(email).then(info => {
    postWithCsrf(`/admin/user/${info.id}/update`, { isAdmin })
      .its('status')
      .should('equal', 200)
  })
}

// Old files of a template are deleted in the background.
function waitUntilGone(url: string, attempt = 1) {
  requestTemplateRoute(url).then(response => {
    if (response.status === 200 && attempt < 10) {
      cy.wait(1_000)
      waitUntilGone(url, attempt + 1)
    } else {
      expect(response.status).not.to.equal(200)
    }
  })
}

before(function () {
  ensureUserExists(user)
  login(ADMIN_EMAIL)
  createTemplatesToken().then(token => {
    adminToken = token
  })
})

describe('publish API', function () {
  const name = projectName('CI Template')
  let templateId: string

  it('creates a template from the zip and PDF', function () {
    login(ADMIN_EMAIL)
    cy.visit('/project')
    publishTemplateVersion(name, {
      zip,
      pdf: PDF,
      authorization: `Bearer ${adminToken}`,
      fields: {
        category: 'thesis',
        license: 'cc_by_4.0',
        description: 'Built by **CI**.',
        author: 'CI Bot',
        language: 'de',
      },
    }).then(({ status, body }) => {
      expect(status, JSON.stringify(body)).to.equal(201)
      expect(body).to.include({ name, version: 1 })
      expect(body.id).to.match(/^[0-9a-f]{24}$/)
      expect(body.url).to.equal(`http://sharelatex/template/${body.id}`)
      templateId = body.id
    })
    cy.then(() => {
      getTemplate(templateId).then(template => {
        expect(template).to.include({
          name,
          category: '/templates/thesis',
          license: 'cc_by_4.0',
          mainFile: 'main.tex',
          compiler: 'pdflatex',
          version: '1',
          descriptionMD: 'Built by **CI**.',
          authorMD: 'CI Bot',
          language: 'de',
          project_id: null,
        })
      })
      requestTemplateRoute(`/template/${templateId}/zip?version=1`)
        .its('status')
        .should('equal', 200)
      requestTemplateRoute(`/template/${templateId}/preview?version=1`)
        .its('status')
        .should('equal', 200)
    })
    expectOwnAuditEntry(ADMIN_EMAIL, 'publish-template').then(entry => {
      expect(entry.info).to.include({ name, version: 1, api: true })
    })
  })

  it('replaces the template with the next version and removes the old files', function () {
    login(ADMIN_EMAIL)
    cy.visit('/project')
    publishTemplateVersion(name, {
      zip: makeZip([
        { name: 'template/' },
        { name: 'template/thesis.tex', data: MAIN_TEX },
      ]),
      pdf: PDF,
      authorization: `Bearer ${adminToken}`,
      fields: { description: 'Version two.' },
    }).then(({ status, body }) => {
      expect(status, JSON.stringify(body)).to.equal(200)
      expect(body).to.include({ id: templateId, name, version: 2 })
    })
    cy.then(() => {
      getTemplate(templateId).then(template => {
        expect(template).to.include({
          version: '2',
          mainFile: 'thesis.tex',
          descriptionMD: 'Version two.',
          // not sent, kept
          category: '/templates/thesis',
          license: 'cc_by_4.0',
          authorMD: 'CI Bot',
        })
      })
      requestTemplateRoute(`/template/${templateId}/zip?version=2`)
        .its('status')
        .should('equal', 200)
      waitUntilGone(`/template/${templateId}/zip?version=1`)
    })
  })

  it('makes projects from the published template', function () {
    login(user)
    openAsTemplate(templateId).then(projectId => {
      cy.request(`/project/${projectId}/entities`)
        .its('body.entities')
        .then((entities: { path: string }[]) => {
          expect(entities.map(entity => entity.path)).to.include('/thesis.tex')
        })
    })
  })

  it('refuses requests without a valid token with 401', function () {
    cy.visit('/login')
    for (const authorization of [undefined, 'Bearer olp_invalid', 'Basic Zm9vOmJhcg==']) {
      publishTemplateVersion(name, { zip, pdf: PDF, authorization })
        .its('status')
        .should('equal', 401)
    }
  })

  it('does not let a templates token through to git-bridge', function () {
    cy.request({
      url: '/oauth/token/info',
      headers: { Authorization: `Bearer ${adminToken}` },
      failOnStatusCode: false,
    })
      .its('status')
      .should('equal', 401)
  })

  it('gives template tokens only to admins and the templates user', function () {
    login(user)
    requestTemplatesToken().its('status').should('equal', 403)
  })

  it('refuses the token of a user who can no longer manage templates with 403', function () {
    setAdmin(user, true)
    login(user)
    createTemplatesToken().then(token => {
      setAdmin(user, false)
      cy.visit('/project')
      publishTemplateVersion(projectName('Not Allowed'), {
        zip,
        pdf: PDF,
        authorization: `Bearer ${token}`,
        fields: { category: 'thesis', license: 'cc_by_4.0' },
      }).then(({ status, body }) => {
        expect(status, JSON.stringify(body)).to.equal(403)
      })
    })
  })

  describe('refuses uploads that cannot be a template, and keeps the template', function () {
    const cases: [string, Parameters<typeof publishTemplateVersion>[1], RegExp][] = [
      ['no zip', { pdf: PDF }, /Send the files zip and pdf/],
      ['no pdf', { zip }, /Send the files zip and pdf/],
      ['a zip that is no zip', { zip: 'not a zip', pdf: PDF }, /zip is not a valid zip archive/],
      ['a PDF that is no PDF', { zip, pdf: 'PK not a pdf' }, /pdf is not a PDF file/],
      ['no .tex file at the top', { zip: makeZip([{ name: 'README.md', data: 'x' }, { name: 'src/main.tex', data: MAIN_TEX }]), pdf: PDF }, /no .tex file at its top level/],
      ['an entry outside the folder', { zip: makeZip([{ name: 'main.tex', data: MAIN_TEX }, { name: '../evil.tex', data: 'x' }]), pdf: PDF }, /unsafe entry/],
      ['an absolute entry', { zip: makeZip([{ name: 'main.tex', data: MAIN_TEX }, { name: '/tmp/evil.tex', data: 'x' }]), pdf: PDF }, /unsafe entry/],
      ['a symbolic link', { zip: makeZip([{ name: 'main.tex', data: MAIN_TEX }, { name: 'link.tex', data: '/etc/passwd', mode: 0o120777 }]), pdf: PDF }, /symbolic link/],
      ['an unknown category', { zip, pdf: PDF, fields: { category: 'nope' } }, /Unknown category/],
    ]
    for (const [title, files, message] of cases) {
      it(title, function () {
        login(ADMIN_EMAIL)
        cy.visit('/project')
        publishTemplateVersion(name, { ...files, authorization: `Bearer ${adminToken}` }).then(({ status, body }) => {
          expect(status, JSON.stringify(body)).to.equal(400)
          expect(body.message).to.match(message)
        })
        cy.then(() => getTemplate(templateId).its('version').should('equal', '2'))
      })
    }

    it('a new template without category and license', function () {
      login(ADMIN_EMAIL)
      cy.visit('/project')
      publishTemplateVersion(projectName('No Category'), { zip, pdf: PDF, authorization: `Bearer ${adminToken}` }).then(({ status, body }) => {
        expect(status).to.equal(400)
        expect(body.message).to.equal('A new template needs a category.')
      })
    })
  })
})
