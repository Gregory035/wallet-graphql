import {
  Field,
  Float,
  GraphQLISODateTime,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';
import { TransactionStatus } from '../generated/prisma/enums.js';

registerEnumType(TransactionStatus, {
  name: 'TransactionStatus',
  description: 'Lifecycle status of a ledger transaction',
});

@ObjectType()
export class TransactionType {
  @Field(() => Int)
  id!: number;

  @Field(() => Int, { nullable: true })
  accountFromId!: number | null;

  @Field(() => Int, { nullable: true })
  accountToId!: number | null;

  @Field(() => Float)
  amount!: number;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;

  @Field(() => Int, { nullable: true })
  parentId!: number | null;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;
}

@ObjectType()
export class AccountMonthlyStatType {
  @Field(() => String)
  month!: string;

  @Field(() => Float)
  income!: number;

  @Field(() => Float)
  expense!: number;

  @Field(() => Int)
  count!: number;
}

@ObjectType()
export class AccountType {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  currency!: string;

  @Field(() => Float)
  balance!: number;

  @Field(() => Float)
  available!: number;

  @Field(() => [TransactionType])
  transactions!: TransactionType[];

  @Field(() => [AccountMonthlyStatType])
  monthlyStats!: AccountMonthlyStatType[];
}

@ObjectType()
export class MonthlyStatType {
  @Field(() => String)
  month!: string;

  @Field(() => String)
  currency!: string;

  @Field(() => Float)
  income!: number;

  @Field(() => Float)
  expense!: number;

  @Field(() => Int)
  count!: number;
}

@ObjectType()
export class UserType {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  name!: string;

  @Field(() => [AccountType])
  accounts!: AccountType[];

  @Field(() => [MonthlyStatType])
  monthlyStats!: MonthlyStatType[];
}
