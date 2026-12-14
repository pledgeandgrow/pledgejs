---
"@pledgestack/kit": minor
---

DataTable: column visibility in the URL (`cols`) with a no-JS column picker, and streamed CSV and XLSX exports (`exportRows`, `csvStream`, `xlsxStream`, `exportResponse`) that page the repository as the file is sent, so 100k-row exports do not load the table into memory.
