import {
  Args,
  Float,
  Int,
  Mutation,
  Parent,
  Query,
  ResolveField,
  Resolver,
} from '@nestjs/graphql';
import { WalletRequestLoader } from './wallet-request.loader.js';
import {
  AccountMonthlyStatType,
  AccountType,
  MonthlyStatType,
  TransactionType,
  UserType,
} from './wallet.models.js';
import { WalletService } from './wallet.service.js';

export interface UserRootModel {
  id: number;
  name: string;
}

export interface AccountRootModel {
  id: number;
  userId: number;
  currency: string;
  balance: number;
  available: number;
}

@Resolver(() => UserType)
export class UserResolver {
  constructor(
    private readonly walletService: WalletService,
    private readonly loader: WalletRequestLoader,
  ) {}

  @Query(() => UserType, { nullable: true })
  async user(@Args('name') name: string): Promise<UserRootModel | null> {
    return this.walletService.findUserByName(name);
  }

  @ResolveField(() => [AccountType])
  async accounts(@Parent() user: UserRootModel): Promise<AccountRootModel[]> {
    return this.loader.getAccountsWithBalances(user.id);
  }

  @ResolveField(() => [MonthlyStatType])
  async monthlyStats(
    @Parent() user: UserRootModel,
  ): Promise<MonthlyStatType[]> {
    return this.loader.getMonthlyStatsForUser(user.id);
  }
}

@Resolver(() => AccountType)
export class AccountResolver {
  constructor(private readonly loader: WalletRequestLoader) {}

  @ResolveField(() => [TransactionType])
  async transactions(
    @Parent() account: AccountRootModel,
  ): Promise<TransactionType[]> {
    return this.loader.getTransactionsForAccount(account.userId, account.id);
  }

  @ResolveField(() => [AccountMonthlyStatType])
  async monthlyStats(
    @Parent() account: AccountRootModel,
  ): Promise<AccountMonthlyStatType[]> {
    return this.loader.getMonthlyStatsForAccount(account.userId, account.id);
  }
}

@Resolver()
export class WalletMutationResolver {
  constructor(private readonly walletService: WalletService) {}

  @Mutation(() => TransactionType)
  async deposit(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => Float }) amount: number,
  ): Promise<TransactionType> {
    return this.walletService.deposit(accountId, amount);
  }

  @Mutation(() => TransactionType)
  async withdraw(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => Float }) amount: number,
  ): Promise<TransactionType> {
    return this.walletService.withdraw(accountId, amount);
  }

  @Mutation(() => TransactionType)
  async transfer(
    @Args('fromAccountId', { type: () => Int }) fromAccountId: number,
    @Args('toAccountId', { type: () => Int }) toAccountId: number,
    @Args('amount', { type: () => Float }) amount: number,
  ): Promise<TransactionType> {
    return this.walletService.transfer(fromAccountId, toAccountId, amount);
  }
}
