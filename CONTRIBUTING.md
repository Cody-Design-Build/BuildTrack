# Contributing

Use a branch and sample data. Include the behavior you changed, the checks you ran and any migration requirements. Use a disposable database for integration tests.

Keep actual names, account identifiers, local paths, pricing, attachments and access tokens out of fixtures, screenshots, logs and commit messages. Review staged files and author metadata before publishing. Report a suspected credential exposure privately to the repository owner. Avoid posting the value in an issue.

The web app and Agent have separate dependency locks. CI builds and tests the software without deploying it. Deployment and rollback procedures belong to the installation operator.
