import { Controller, Post, Body, Logger, HttpCode } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsString, IsOptional } from 'class-validator';

class CspViolationDto {
  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'document-uri'?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'violated-directive'?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'effective-directive'?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'original-policy'?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'blocked-uri'?: string;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'source-file'?: string;

  @ApiPropertyOptional()
  @IsOptional()
  'line-number'?: number;

  @ApiPropertyOptional()
  @IsOptional()
  'column-number'?: number;

  @ApiPropertyOptional()
  @IsString()
  @IsOptional()
  'status-code'?: string;
}

class CspReportDto {
  @ApiProperty({ type: () => CspViolationDto })
  'csp-report'!: CspViolationDto;
}

@ApiTags('csp-report')
@Controller('csp-report')
export class CspReporterController {
  private readonly logger = new Logger(CspReporterController.name);
  private violations: CspViolationDto[] = [];
  private readonly maxViolations = 1000;

  @Post()
  @HttpCode(204)
  handleCspViolation(@Body() report: CspReportDto) {
    const violation = report['csp-report'];

    this.logger.warn('CSP Violation Detected', {
      documentUri: violation['document-uri'],
      violatedDirective: violation['violated-directive'],
      effectiveDirective: violation['effective-directive'],
      blockedUri: violation['blocked-uri'],
      sourceFile: violation['source-file'],
      lineNumber: violation['line-number'],
      columnNumber: violation['column-number'],
    });

    this.violations.push(violation);
    if (this.violations.length > this.maxViolations) {
      this.violations.shift();
    }
  }

  getViolations(): CspViolationDto[] {
    return this.violations;
  }

  clearViolations(): void {
    this.violations = [];
  }
}
