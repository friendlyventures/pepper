# Contributing to Pepper

Bug reports and pull requests belong in this repository. For a bug, include the
platform, app and node versions, and steps to reproduce it. Use test data; do
not attach real conversations, invitations, credentials or signing material.
Report vulnerabilities privately through [SECURITY.md](SECURITY.md).

Start with the [development guide](docs/development.md) to run two local nodes
and build the clients. Keep each pull request focused, explain the behavior it
changes, and include the checks you ran. Add tests for behavior that could
regress; a documentation or other reversible edit does not need a new test.

Pull requests run hosted CI and a disclosure guard that checks for credential
paths, private network details and unreviewed binary files. Maintainers review
the code and merge accepted changes into `main`. Releases are built from a
reviewed public commit by separate private signing automation; contributors do
not need access to that automation to build or test Pepper.

Pepper is licensed under [Apache 2.0](LICENSE). [ASSETS.md](ASSETS.md) lists
bundled media and third-party notices.
