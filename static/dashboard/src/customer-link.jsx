import React, { useRef, useState } from 'react';
import { copyText, customerLink } from './api';

/**
 * "Customer link" on a Jira issue (software projects): the address under which a customer can open this
 * item in the portal's read-only view, to share with them (mails, release notes). Nothing is stored on the
 * issue; the link is put together from the site and the key. It grants nothing: whether a customer sees the
 * item is decided when the view loads it, as in Reporting.
 */
export function CustomerLinkPanel({ issueKey, siteUrl }) {
  const [copied, setCopied] = useState(false);
  const field = useRef(null);
  const link = issueKey ? customerLink(siteUrl, issueKey) : '';
  if (!link) return <p className="hint">The link is not available here.</p>;
  const copy = async () => {
    setCopied(await copyText(link, field.current));
    setTimeout(() => setCopied(false), 4000);
  };
  return (
    <div className="customer-link">
      <div className="customer-link-row">
        <input ref={field} readOnly value={link} aria-label="Customer link" onFocus={(e) => e.target.select()} />
        <button className="primary" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="hint">Opens this item in the customer portal, for customers who are allowed to see it.</p>
    </div>
  );
}
