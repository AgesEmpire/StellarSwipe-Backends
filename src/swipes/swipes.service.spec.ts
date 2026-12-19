import {
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { CreateSwipeDto } from './dto/create-swipe.dto';
import { Match } from './entities/match.entity';
import { Swipe, SwipeDirection } from './entities/swipe.entity';
import {
  MATCH_CREATED_EVENT,
  SwipesService,
} from './swipes.service';

const SWIPER_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';
const MATCH_ID = '33333333-3333-4333-8333-333333333333';

describe('SwipesService', () => {
  let service: SwipesService;
  let swipeRepository: jest.Mocked<Partial<Repository<Swipe>>>;
  let matchRepository: jest.Mocked<Partial<Repository<Match>>>;
  let eventEmitter: { emit: jest.Mock };

  beforeEach(() => {
    swipeRepository = {
      findOne: jest.fn(),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({ id: 'swipe-id', ...value })),
    };
    matchRepository = {
      findOne: jest.fn(),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => ({
        id: MATCH_ID,
        matchedAt: new Date('2026-12-19T00:00:00.000Z'),
        ...value,
      })),
    };
    eventEmitter = { emit: jest.fn() };
    service = new SwipesService(
      swipeRepository as Repository<Swipe>,
      matchRepository as Repository<Match>,
      eventEmitter as unknown as EventEmitter2,
    );
  });

  const like = (): CreateSwipeDto => ({
    swiperId: SWIPER_ID,
    targetId: TARGET_ID,
    direction: SwipeDirection.LIKE,
  });

  it('persists a swipe and returns it', async () => {
    swipeRepository.findOne!.mockResolvedValue(null);

    const result = await service.createSwipe(like());

    expect(swipeRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({
        swiperId: SWIPER_ID,
        targetId: TARGET_ID,
        direction: SwipeDirection.LIKE,
      }),
    );
    expect(result.swipe).toMatchObject({
      swiperId: SWIPER_ID,
      targetId: TARGET_ID,
      direction: SwipeDirection.LIKE,
    });
    expect(result.match).toBeNull();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('rejects a duplicate swipe with 409', async () => {
    swipeRepository.findOne!.mockResolvedValue({
      id: 'existing',
      swiperId: SWIPER_ID,
      targetId: TARGET_ID,
      direction: SwipeDirection.LIKE,
    } as Swipe);

    await expect(service.createSwipe(like())).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(swipeRepository.save).not.toHaveBeenCalled();
  });

  it('maps a database unique violation to 409', async () => {
    swipeRepository.findOne!.mockResolvedValue(null);
    swipeRepository.save!.mockRejectedValue({ code: '23505' });

    await expect(service.createSwipe(like())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('rejects swiping on oneself', async () => {
    await expect(
      service.createSwipe({ ...like(), targetId: SWIPER_ID }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(swipeRepository.findOne).not.toHaveBeenCalled();
  });

  it('creates a match and emits an event on a reciprocal like', async () => {
    swipeRepository.findOne!
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'reverse',
        swiperId: TARGET_ID,
        targetId: SWIPER_ID,
        direction: SwipeDirection.LIKE,
      } as Swipe);
    matchRepository.findOne!.mockResolvedValue(null);

    const result = await service.createSwipe(like());

    expect(result.match).toMatchObject({
      id: MATCH_ID,
      userAId: SWIPER_ID,
      userBId: TARGET_ID,
    });
    expect(eventEmitter.emit).toHaveBeenCalledWith(
      MATCH_CREATED_EVENT,
      expect.objectContaining({
        matchId: MATCH_ID,
        userAId: SWIPER_ID,
        userBId: TARGET_ID,
      }),
    );
  });

  it('stores the pair in canonical order regardless of swiper', async () => {
    const first = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const second = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    swipeRepository.findOne!
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'reverse',
        swiperId: second,
        targetId: first,
        direction: SwipeDirection.LIKE,
      } as Swipe);
    matchRepository.findOne!.mockResolvedValue(null);

    const result = await service.createSwipe({
      swiperId: first,
      targetId: second,
      direction: SwipeDirection.LIKE,
    });

    expect(matchRepository.create).toHaveBeenCalledWith({
      userAId: second,
      userBId: first,
    });
    expect(result.match?.userAId).toBe(second);
    expect(result.match?.userBId).toBe(first);
  });

  it('does not emit another event when the match already exists', async () => {
    swipeRepository.findOne!
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'reverse',
        swiperId: TARGET_ID,
        targetId: SWIPER_ID,
        direction: SwipeDirection.LIKE,
      } as Swipe);
    matchRepository.findOne!.mockResolvedValue({
      id: MATCH_ID,
      userAId: SWIPER_ID,
      userBId: TARGET_ID,
    } as Match);

    const result = await service.createSwipe(like());

    expect(result.match?.id).toBe(MATCH_ID);
    expect(matchRepository.save).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });

  it('does not create a match for a dislike', async () => {
    swipeRepository.findOne!.mockResolvedValue(null);

    const result = await service.createSwipe({
      ...like(),
      direction: SwipeDirection.DISLIKE,
    });

    expect(swipeRepository.findOne).toHaveBeenCalledTimes(1);
    expect(result.match).toBeNull();
    expect(matchRepository.save).not.toHaveBeenCalled();
    expect(eventEmitter.emit).not.toHaveBeenCalled();
  });
});
