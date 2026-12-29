import { memo, useLayoutEffect } from 'react';
import ReactMarkdown from 'react-markdown';

interface RichMessageContentProps {
  text: string;
  onRendered?: () => void;
}

const RichMessageContent = memo(function RichMessageContent({
  text,
  onRendered,
}: RichMessageContentProps) {
  useLayoutEffect(() => {
    onRendered?.();
  }, [onRendered]);

  return <ReactMarkdown>{text}</ReactMarkdown>;
});

export default RichMessageContent;
