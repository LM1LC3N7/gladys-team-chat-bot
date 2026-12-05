# Third-party notices

This integration contains no code taken from another project.

## Sources it follows

- **Webex REST API documentation** (developer.webex.com: Messages, Rooms, People, API errors, rate
  limiting, bots): read to write the requests and the fake server of the tests, nothing copied. No
  answer of the real service is redistributed: the test fixtures are synthetic.
- **Webex developer terms of service**: section 4.3 (no Cisco trademark in the name or logo of an app,
  hence the descriptive name and no logo), section 8.11 (privacy policy: see the Privacy section of the
  guides). Webex and Cisco are trademarks of Cisco Systems, Inc.; this integration is unofficial, not
  affiliated with nor endorsed by Cisco.

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), the Gladys Assistant SDK, installed by npm in the
  image with its own license file.

## Test helpers

- `test/kit/` is a copy of parts of `gladys-testkit` (Apache-2.0, same author as this repository): fake
  HTTP/HTTPS servers, test clocks. Used by the tests only, not in the image.
