import OError from '@overleaf/o-error'

export class TemplateNameConflictError extends OError {
  constructor(ownerId, message = 'template_with_this_title_exists_and_owned_by_x') {
    super(message, { ownerId })
  }
}

export class RecompileRequiredError extends OError {
  constructor(message = 'Recompile required') {
    super(message, { status: 400 })
  }
}

export class MainFileRequiredError extends OError {
  constructor(message = 'Main file required') {
    super(message, { status: 400 })
  }
}

// A zip, PDF or field of the publish API that cannot become a template: the
// message is safe to show to the client
export class InvalidTemplateUploadError extends OError {
  constructor(message, status = 400) {
    super(message, { status })
  }
}

// The filestore refused the zip or PDF of a template
export class TemplateFilesUploadError extends OError {
  constructor(uploadErrors) {
    super('Template upload failed', { uploadErrors })
  }
}
