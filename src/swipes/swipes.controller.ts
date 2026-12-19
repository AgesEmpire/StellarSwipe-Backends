import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { CreateSwipeDto } from './dto/create-swipe.dto';
import { SwipesService } from './swipes.service';

@Controller('swipes')
@UsePipes(new ValidationPipe({ transform: true, whitelist: true }))
export class SwipesController {
  constructor(private readonly swipesService: SwipesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  createSwipe(@Body() createSwipeDto: CreateSwipeDto) {
    return this.swipesService.createSwipe(createSwipeDto);
  }
}
