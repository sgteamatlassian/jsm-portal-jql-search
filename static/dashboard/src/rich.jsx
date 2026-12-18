import React from 'react';
import { router } from '@forge/bridge';

// Formatted text of the ticket view: the nodes the resolver kept from Jira's ADF (src/lib/adf.js cleanNode).
// Only known node types are drawn and links were checked there (web and mail addresses only); everything is
// rendered as React elements, never as HTML.

const openLink = (e, href) => {
  e.preventDefault();
  router.open(href);
};

function withMarks(text, marks = []) {
  return marks.reduceRight((child, m) => {
    switch (m.type) {
      case 'strong':
        return <strong>{child}</strong>;
      case 'em':
        return <em>{child}</em>;
      case 'underline':
        return <u>{child}</u>;
      case 'strike':
        return <s>{child}</s>;
      case 'code':
        return <code>{child}</code>;
      case 'link':
        return (
          <a href={m.attrs.href} onClick={(e) => openLink(e, m.attrs.href)} title={m.attrs.href} rel="noreferrer">
            {child}
          </a>
        );
      default:
        return child;
    }
  }, text);
}

const children = (node) => (node.content ?? []).map((c, i) => <Node key={i} node={c} />);

function Node({ node }) {
  switch (node.type) {
    case 'text':
      return withMarks(node.text, node.marks);
    case 'hardBreak':
      return <br />;
    case 'rule':
      return <hr />;
    case 'status':
      return <span className="lozenge rich-status">{node.text}</span>;
    case 'paragraph':
      return <p>{children(node)}</p>;
    case 'heading': {
      const Tag = `h${node.attrs?.level ?? 1}`;
      return <Tag>{children(node)}</Tag>;
    }
    case 'bulletList':
      return <ul>{children(node)}</ul>;
    case 'orderedList':
      return <ol start={node.attrs?.order}>{children(node)}</ol>;
    case 'listItem':
      return <li>{children(node)}</li>;
    case 'codeBlock':
      return (
        <pre>
          <code>{(node.content ?? []).map((c) => c.text ?? '').join('')}</code>
        </pre>
      );
    case 'blockquote':
      return <blockquote>{children(node)}</blockquote>;
    case 'panel':
      return <div className={`rich-panel ${node.attrs?.panelType ?? 'info'}`}>{children(node)}</div>;
    case 'table':
      return (
        <div className="rich-table">
          <table>
            <tbody>{children(node)}</tbody>
          </table>
        </div>
      );
    case 'tableRow':
      return <tr>{children(node)}</tr>;
    case 'tableHeader':
      return (
        <th colSpan={node.attrs?.colspan} rowSpan={node.attrs?.rowspan}>
          {children(node)}
        </th>
      );
    case 'tableCell':
      return (
        <td colSpan={node.attrs?.colspan} rowSpan={node.attrs?.rowspan}>
          {children(node)}
        </td>
      );
    case 'expand':
    case 'nestedExpand':
      return (
        <details className="rich-expand">
          <summary>{node.attrs?.title || 'Details'}</summary>
          {children(node)}
        </details>
      );
    default:
      return <>{children(node)}</>;
  }
}

/** Formatted text (an array of cleaned ADF nodes). */
export function Rich({ nodes }) {
  return (
    <div className="rich">
      {(nodes ?? []).map((n, i) => (
        <Node key={i} node={n} />
      ))}
    </div>
  );
}
