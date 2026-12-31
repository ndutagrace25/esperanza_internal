/** Company details printed on client-facing documents (quotations, invoices, job cards). */
export const COMPANY = {
  name: "Esperanza DS Ltd",
  phone: "+254722946748 / +254708807403",
  email: "info@esperanza.co.ke",
  address: "Nairobi, Kenya",
} as const;

/** How clients pay us, as written in SMS messages. */
export const PAYMENT_DETAILS = [
  "Company name: ESPERANZA DIGITAL SOLUTIONS LTD",
  "Bank account: 2053858417",
  "Paybill: 303030",
  "Account number: 2053858417",
].join("\n");
