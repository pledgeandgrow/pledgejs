---
"pledgestack-server": patch
---

`pledge dev`: a server error in the overlay shows its file, line and code frame again when the app's path reaches the server in another form than the stack trace's (a Windows 8.3 short name such as `C:\Users\RUNNER~1`, or a symlinked folder). Both are now compared as real paths.
