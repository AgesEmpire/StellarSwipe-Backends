import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Report } from './entities/report.entity';
import { User } from '../users/entities/user.entity';

export type ReportStatus = 'pending' | 'reviewed' | 'actioned' | 'dismissed';
export type ReportAction = 'warn' | 'ban' | 'dismiss';

const VALID_STATUSES: ReportStatus[] = ['pending', 'reviewed', 'actioned', 'dismissed'];
const VALID_ACTIONS: ReportAction[] = ['warn', 'ban', 'dismiss'];

@Injectable()
export class ReportsService {
  constructor(
    @InjectRepository(Report)
    private readonly reportRepository: Repository<Report>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  async listReports(): Promise<Report[]> {
    return this.reportRepository.find({
      relations: ['reporter', 'reportedUser'],
      order: { createdAt: 'DESC' },
    });
  }

  async updateReport(
    id: string,
    status: ReportStatus,
    action?: ReportAction,
  ): Promise<Report> {
    if (!VALID_STATUSES.includes(status)) {
      throw new BadRequestException(`Invalid report status: ${status}`);
    }
    if (action && !VALID_ACTIONS.includes(action)) {
      throw new BadRequestException(`Invalid report action: ${action}`);
    }

    const report = await this.reportRepository.findOne({
      where: { id },
      relations: ['reporter', 'reportedUser'],
    });
    if (!report) {
      throw new NotFoundException(`Report ${id} not found`);
    }

    report.status = status;
    if (action) {
      report.action = action;
    }

    if (action === 'ban' && report.reportedUser) {
      report.reportedUser.isBanned = true;
      await this.userRepository.save(report.reportedUser);
    }

    return this.reportRepository.save(report);
  }
}
