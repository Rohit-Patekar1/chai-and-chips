import { Injectable, UnauthorizedException, BadRequestException, ConflictException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import * as jwt from 'jsonwebtoken';
import { DbService } from '../db/db.service';
import { config } from '../config';

export interface AuthUser { id: string; username: string; avatar: number }

const USERNAME = /^[A-Za-z0-9_]{3,16}$/;

@Injectable()
export class AuthService {
  constructor(private readonly db: DbService) {}

  private sign(u: AuthUser) {
    return jwt.sign({ sub: u.id, name: u.username, av: u.avatar }, config.jwtSecret, { expiresIn: config.jwtTtl } as jwt.SignOptions);
  }

  async register(username: unknown, password: unknown, avatar: unknown) {
    if (typeof username !== 'string' || !USERNAME.test(username)) throw new BadRequestException('Username must be 3-16 letters, numbers or _');
    if (typeof password !== 'string' || password.length < 6 || password.length > 100) throw new BadRequestException('Password must be at least 6 characters');
    const av = Number.isInteger(avatar) && (avatar as number) >= 0 && (avatar as number) < 12 ? (avatar as number) : Math.floor(Math.random() * 12);
    const hash = await bcrypt.hash(password, 10);
    try {
      const r = await this.db.tx(async (c) => {
        const ins = await c.query('insert into users(username, username_lower, password_hash, chips, avatar) values ($1,$2,$3,$4,$5) returning id, username, avatar, chips',
          [username, username.toLowerCase(), hash, config.startingChips, av]);
        await c.query("insert into ledger(user_id, delta, reason, wallet_after) values ($1,$2,'welcome',$2)", [ins.rows[0].id, config.startingChips]);
        return ins.rows[0];
      });
      const user = { id: String(r.id), username: r.username, avatar: r.avatar };
      return { token: this.sign(user), user };
    } catch (e: any) {
      if (e?.code === '23505') throw new ConflictException('That username is taken');
      throw e;
    }
  }

  async login(username: unknown, password: unknown) {
    if (typeof username !== 'string' || typeof password !== 'string') throw new UnauthorizedException('Wrong username or password');
    const r = await this.db.query('select id, username, avatar, password_hash from users where username_lower=$1', [username.toLowerCase()]);
    const row = r.rows[0];
    if (!row || !(await bcrypt.compare(password, row.password_hash))) throw new UnauthorizedException('Wrong username or password');
    const user = { id: String(row.id), username: row.username, avatar: row.avatar };
    return { token: this.sign(user), user };
  }

  verify(token: unknown): AuthUser {
    if (typeof token !== 'string' || !token) throw new UnauthorizedException('Please sign in');
    try {
      const p = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
      return { id: String(p.sub), username: String(p.name), avatar: Number(p.av) || 0 };
    } catch {
      throw new UnauthorizedException('Your session has expired, please sign in again');
    }
  }

  fromHeader(header: string | undefined): AuthUser {
    return this.verify(header?.startsWith('Bearer ') ? header.slice(7) : undefined);
  }
}
