import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CopyPolicyVersion, CopyTradeExecution } from './copy-policy-version.entity';
import { CopyPolicyVersionService } from './copy-policy-version.service';
import { FollowerExecutionCircuitBreakerService } from './follower-execution-circuit-breaker.service';

@Module({
  imports: [TypeOrmModule.forFeature([CopyPolicyVersion, CopyTradeExecution])],
  providers: [CopyPolicyVersionService, FollowerExecutionCircuitBreakerService],
  exports: [CopyPolicyVersionService, FollowerExecutionCircuitBreakerService],
})
export class CopyPolicyModule {}
