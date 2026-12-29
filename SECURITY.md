# Security policy

DashBase has two parts with different exposure:

- The API in `server/` stores accounts, uploaded recordings, GPS tracks and share
  links.
- The web app, with the editor for recordings in the library, runs in the
  browser.

## Reporting a vulnerability

Please report suspected vulnerabilities privately rather than in a public issue:

- Use **Report a vulnerability** on the repository's
  [security page](https://github.com/Silvio-Raini/dashbase/security) when it is
  available.
- Otherwise, [open an issue](https://github.com/Silvio-Raini/dashbase/issues/new)
  that only asks for a private contact. Leave out all details of the problem.

If the problem also affects the original everydashcam app, report it to that
project too, at **feedback@everydashcam.app**.

Include a description, steps to reproduce the problem, and the affected version
or commit in the private report.

## Scope

In scope:

- access to another user's recordings, GPS data, notes or shares;
- bypassing the login, or the password, expiry or revocation of a share link;
- private GPS data, account details or storage keys on public pages;
- XSS or injection in the app or the API;
- unsafe handling of recording files;
- dependency vulnerabilities that reach the browser or the server;
- weaknesses in the app's Content Security Policy.

Out of scope:

- issues that require modified code or an insecure server configuration;
- the optional analytics and map services operated by third parties;
- behavior caused by a malicious browser extension.
