export interface HTMLAttributes<T> {
  style?: string;
}

export interface InputHTMLAttributes<T> extends HTMLAttributes<T> {
  value?: string;
}