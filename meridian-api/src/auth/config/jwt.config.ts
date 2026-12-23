import { registerAs } from '@nestjs/config';

export default registerAs('jwt', () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }

  const audience = process.env.JWT_TOKEN_AUDIENCE;
  const issuer = process.env.JWT_TOKEN_ISSUER;
  if (process.env.NODE_ENV === 'production') {
    if (!audience) {
      throw new Error('JWT_TOKEN_AUDIENCE is required in production');
    }
    if (!issuer) {
      throw new Error('JWT_TOKEN_ISSUER is required in production');
    }
  }

  const ttl = parseInt(process.env.JWT_ACCESS_TOKEN_TTL ?? '900', 10);
  const Rttl = parseInt(process.env.JWT_REFRESH_TOKEN_TTL ?? '604800', 10);

  return {
    secret,
    audience: audience ?? '',
    issuer: issuer ?? '',
    ttl,
    Rttl,
  };
});
