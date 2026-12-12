import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/** A registered fingerprint / passkey device (migration 1838). */
@Entity('user_passkeys')
export class UserPasskey {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** `erp_users.id` */
  @Index('idx_user_passkeys_user_id')
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  /** base64url */
  @Column({ name: 'credential_id', type: 'text', unique: true })
  credentialId: string;

  /** COSE public key, base64url */
  @Column({ name: 'public_key', type: 'text' })
  publicKey: string;

  @Column({
    type: 'bigint',
    default: 0,
    transformer: { to: (value: number) => value, from: (value: string) => Number(value) },
  })
  counter: number;

  @Column({ name: 'device_label', type: 'varchar', length: 120 })
  deviceLabel: string;

  @Column({ type: 'jsonb', nullable: true })
  transports: string[] | null;

  @Column({ name: 'last_used_at', type: 'timestamp with time zone', nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt: Date;
}
