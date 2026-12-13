# Privacy

The TOU Rate Analyzer is a static website with local-only processing.

- Usage data is parsed in the browser.
- Bill calculations and charts run in the browser.
- Imported data is saved only in this site's IndexedDB storage.
- The app has no backend, analytics, telemetry, or remote upload path.
- CSV files and approved extension imports can include service addresses, item numbers and meter numbers alongside timestamps and electricity usage. The analyzer uses these details to keep each site's readings and charts separate.
- **Clear current data** closes the current analysis. Use **Delete** to remove a saved import, including all of its sites, or clear the site's browser data to remove all imports.

The optional extension bridge does not give websites direct access to extension
storage. It uses Chrome's externally connectable messaging API, requires an
allowlisted origin, and requires explicit user approval in the extension before
each import. The analyzer receives the latest saved readings and available site
details for the sites you approve. Clearing the extension leaves this separate
local copy intact.
