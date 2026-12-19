import { Module } from '@nestjs/common';
import { WalletRequestLoader } from './wallet-request.loader.js';
import {
  AccountResolver,
  UserResolver,
  WalletMutationResolver,
} from './wallet.resolver.js';
import { WalletService } from './wallet.service.js';

@Module({
  providers: [
    WalletService,
    WalletRequestLoader,
    UserResolver,
    AccountResolver,
    WalletMutationResolver,
  ],
  exports: [WalletService],
})
export class WalletModule {}
