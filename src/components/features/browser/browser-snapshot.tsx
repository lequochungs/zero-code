interface BrowserSnaphsotProps {
  src: string;
}

export function BrowserSnapshot({ src }: BrowserSnaphsotProps) {
  return (
    <img src={src} className="block w-full h-auto" alt="Browser screenshot" />
  );
}
