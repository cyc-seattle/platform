// The records the external domain answers with, copied from Porkbun so the zone matches it before
// delegation (#150). `scripts/compare-dns.ts` reads this list too, so it holds no Pulumi values.

export interface DnsRecord {
  /** Relative to the domain; "" is the apex. */
  name: string;
  type: "A" | "CNAME" | "MX" | "TXT";
  ttl: number;
  /** In Cloud DNS's zone-file form: names end in a dot, and TXT strings are quoted. */
  rrdatas: string[];
}

export const externalRecords: DnsRecord[] = [
  // The website, on Firebase Hosting's csc-website site (#211). `www` answers 301 to the bare domain.
  // To roll back to Wix: A 185.230.63.107, and www CNAME pointing.wixdns.net.
  { name: "", type: "A", ttl: 300, rrdatas: ["199.36.158.100"] },
  // www is back on Wix while Firebase Hosting verifies it (#211); restore csc-website.web.app. then.
  { name: "www", type: "CNAME", ttl: 300, rrdatas: ["pointing.wixdns.net."] },

  // Google Workspace mail.
  {
    name: "",
    type: "MX",
    ttl: 600,
    rrdatas: [
      "1 aspmx.l.google.com.",
      "5 alt1.aspmx.l.google.com.",
      "5 alt2.aspmx.l.google.com.",
      "10 alt3.aspmx.l.google.com.",
      "10 alt4.aspmx.l.google.com.",
    ],
  },
  {
    name: "",
    type: "TXT",
    ttl: 600,
    rrdatas: [
      '"google-site-verification=ljnCtIm2Fg6jW45IWhaoJa2arfDh9Bw1y5_Kua9I3uM"',
      '"v=spf1 include:_spf.google.com include:amazonses.com ~all"',
      // Gives the csc-website Firebase Hosting site ownership of the domain and its subdomains, ahead
      // of the cutover from Wix (#211).
      '"hosting-site=csc-website"',
    ],
  },
  { name: "_dmarc", type: "TXT", ttl: 300, rrdatas: ['"v=DMARC1; p=none;"'] },

  // Firebase Hosting's ACME challenges, so it can issue the website's certificate before the A and www
  // records point at it (#211). Hosting's customDomains API lists them under cert.verification.dns.
  { name: "_acme-challenge", type: "TXT", ttl: 300, rrdatas: ['"T124lm6FqE4dUdYqsLX9sqeBwBctdcpOxVW28RoMY3E"'] },
  { name: "_acme-challenge.www", type: "TXT", ttl: 300, rrdatas: ['"jCA4CEqh85ntIdLfhoJc6N1h5S5B6uk5M9auHabjI1g"'] },

  // Google Workspace's DKIM key, selector `dkim`: Workspace already signs with it (#210).
  {
    name: "dkim._domainkey",
    type: "TXT",
    ttl: 3600,
    rrdatas: [
      '"v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDYuvAoyG5PDrZ/DjvaHzTIMBomgTo/RdDdz1cu0FAjKSUJ9RUsu3Be5knJJtoaVo6zf+QwPZqpX6vplf/C8ATMvXnHtPMvSuDJO9Wjbam6iMvQ8S3PJUM7DzWPCbCuMwXGGaq9JwNGKHQjPWsx8x50NmM+IJyfbzWwYoecr46xTwIDAQAB"',
    ],
  },

  // Mailchimp's DKIM keys, for the newsletter until Listmonk replaces it (#180).
  { name: "k2._domainkey", type: "CNAME", ttl: 300, rrdatas: ["dkim2.mcsv.net."] },
  { name: "k3._domainkey", type: "CNAME", ttl: 300, rrdatas: ["dkim3.mcsv.net."] },
];
