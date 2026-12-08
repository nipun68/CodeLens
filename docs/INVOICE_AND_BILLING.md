# Invoice Generation, PDF Rendering & Email Delivery

## Native CodeLens Billing Engine

Inspired by `piratuks/invoice-builder` (immutable snapshots & structured A4 layout) and `IamRamgarhia/Free-GST-Billing-Software` (India tax regime separation & integer minor units), CodeLens implements native invoicing in MongoDB Atlas via:
- [`server/services/invoiceService.js`](../server/services/invoiceService.js)
- [`server/services/pdfInvoiceService.js`](../server/services/pdfInvoiceService.js)
- [`server/services/emailDeliveryService.js`](../server/services/emailDeliveryService.js)

## Tax & Document Type Integrity

- **Never invents GSTINs or tax rates**:
  - When `TAX_ENABLED=true`, `BUSINESS_GSTIN` is configured, and `TAX_RATE_PERCENT > 0`, CodeLens issues a **Tax Invoice** (`CL-INV-YYYYMM-XXXX`, `type: 'invoice'`) with:
    - Intrastate (`seller.state === buyer.state` in India): **CGST + SGST** split evenly in integer minor units.
    - Interstate (`seller.state !== buyer.state` in India): **IGST**.
  - Otherwise, CodeLens issues a **Payment Receipt** (`CL-RCPT-YYYYMM-XXXX`, `type: 'receipt'`) with `tax: 0` and an explicit note that it is not a GST tax invoice.

## Immutability, Credit Notes & Ownership

- Each `InvoiceRecord` stores frozen `sellerSnapshot`, `buyerSnapshot`, and `planSnapshot` at issuance time. Future plan price or business address edits never mutate historical invoices.
- Unique index `{ orderId: 1, type: 1 }` prevents duplicate invoices on retried webhooks.
- Refunds issue a separate immutable **Credit Note** (`CL-CN-YYYYMM-XXXX`) linked via `parentInvoiceId`, keeping the original invoice's amounts intact.
- `GET /api/billing/invoices`, `GET /api/billing/invoices/:invoiceNumber`, and `GET /api/billing/invoices/:invoiceNumber/pdf` enforce `invoice.accountId === req.accountId` (HTTP 404 on unauthorized access).

## A4 PDF Generation & Email Retry Queue

- Uses `pdfkit` to render branded A4 PDFs stored securely in `INVOICE_STORAGE_DIR` (`data/invoices/`) with filename traversal checks (`resolveSafeInvoicePdfPath()`), and deterministically re-renders from the MongoDB snapshot if the disk file is absent.
- `sendInvoiceConfirmationEmail()` attaches the PDF, logs to `EmailDeliveryLog`, avoids duplicate sends for the same invoice, and schedules failed SMTP deliveries for exponential backoff retries (`retryPendingInvoiceEmails()`).
