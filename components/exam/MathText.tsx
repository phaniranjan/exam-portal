'use client';

import React, { useMemo } from 'react';
import katex from 'katex';

interface MathTextProps {
  text: string;
  className?: string;
}

export const MathText: React.FC<MathTextProps> = ({ text, className = '' }) => {
  const renderedContent = useMemo(() => {
    if (!text) return null;

    // Split text by $$...$$ (display math) and $...$ (inline math)
    const regex = /(\$\$[\s\S]*?\$\$|\$[^\$]+?\$)/g;
    const parts = text.split(regex);

    return parts.map((part, index) => {
      if (part.startsWith('$$') && part.endsWith('$$')) {
        const math = part.slice(2, -2).trim();
        try {
          const html = katex.renderToString(math, {
            displayMode: true,
            throwOnError: false,
            trust: false,
            maxExpand: 500,
          });
          return (
            <span
              key={`math-block-${index}`}
              className="my-3 block text-center overflow-x-auto py-1"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        } catch {
          return <span key={`raw-block-${index}`}>{part}</span>;
        }
      } else if (part.startsWith('$') && part.endsWith('$')) {
        const math = part.slice(1, -1).trim();
        try {
          const html = katex.renderToString(math, {
            displayMode: false,
            throwOnError: false,
            trust: false,
            maxExpand: 500,
          });
          return (
            <span
              key={`math-inline-${index}`}
              className="inline-block px-1 align-baseline text-current"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        } catch {
          return <span key={`raw-inline-${index}`}>{part}</span>;
        }
      }

      // Render line breaks for non-math sections
      const lines = part.split('\n');
      if (lines.length > 1) {
        return (
          <React.Fragment key={`text-lines-${index}`}>
            {lines.map((line, lIdx) => (
              <React.Fragment key={`line-${lIdx}`}>
                {renderFormattedText(line)}
                {lIdx < lines.length - 1 && <br />}
              </React.Fragment>
            ))}
          </React.Fragment>
        );
      }

      return <span key={`text-span-${index}`}>{renderFormattedText(part)}</span>;
    });
  }, [text]);

  return <div className={className}>{renderedContent}</div>;
};

/**
 * Basic inline text formatting (e.g., **bold**)
 */
function renderFormattedText(text: string): React.ReactNode {
  if (!text) return null;
  const boldParts = text.split(/(\*\*[^*]+?\*\*)/g);
  return boldParts.map((bPart, bIdx) => {
    if (bPart.startsWith('**') && bPart.endsWith('**')) {
      return (
        <strong key={`b-${bIdx}`} className="font-semibold text-slate-900 dark:text-slate-100">
          {bPart.slice(2, -2)}
        </strong>
      );
    }
    return bPart;
  });
}

export default MathText;
