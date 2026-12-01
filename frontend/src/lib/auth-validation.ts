import { z } from 'zod';

export const usernameSchema = z.string().regex(
  /^[A-Za-z0-9]{3,30}(?![\s\S])/,
  'Tên đăng nhập phải gồm 3–30 chữ cái ASCII (A–Z, a–z) hoặc chữ số (0–9), không dấu, không khoảng trắng hay ký tự đặc biệt',
);
