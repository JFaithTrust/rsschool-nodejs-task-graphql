import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { createGqlResponseSchema, gqlResponseSchema } from './schemas.js';
import {
  execute,
  GraphQLSchema,
  parse,
  specifiedRules,
  validate,
  GraphQLInputObjectType,
  GraphQLNonNull,
  GraphQLString,
  GraphQLFloat,
  GraphQLObjectType,
  GraphQLBoolean,
  GraphQLInt,
  GraphQLEnumType,
  GraphQLList,
} from 'graphql';
import {
  MemberType as PrismaMemberType,
  Post as PrismaPost,
  PrismaClient,
  Profile as PrismaProfile,
  User as PrismaUser,
  SubscribersOnAuthors,
} from '@prisma/client';
import type { DocumentNode, GraphQLFieldConfigMap, GraphQLResolveInfo } from 'graphql';
import DataLoader from 'dataloader';
import { MemberTypeId } from '../../routes/member-types/schemas.js';
import { UUIDType } from './types/uuid.js';
import type { Static } from '@fastify/type-provider-typebox';
import { createUserSchema, changeUserByIdSchema } from '../users/schemas.js';
import { createProfileSchema, changeProfileByIdSchema } from '../profiles/schemas.js';
import { createPostSchema, changePostByIdSchema } from '../posts/schemas.js';
import { parseResolveInfo, ResolveTree } from 'graphql-parse-resolve-info';
import depthLimit from 'graphql-depth-limit';

type GraphQLContext = {
  prisma: PrismaClient;
  loaders: ReturnType<typeof createLoaders>;
};

type CreateUserDto = Static<(typeof createUserSchema)['body']>;
type ChangeUserDto = Static<(typeof changeUserByIdSchema)['body']>;
type CreateProfileDto = Static<(typeof createProfileSchema)['body']>;
type ChangeProfileDto = Static<(typeof changeProfileByIdSchema)['body']>;
type CreatePostDto = Static<(typeof createPostSchema)['body']>;
type ChangePostDto = Static<(typeof changePostByIdSchema)['body']>;

type GraphQLUser = PrismaUser & {
  __userSubscribedTo?: PrismaUser[];
  __subscribedToUser?: PrismaUser[];
};

type GraphQLProfile = PrismaProfile;

const MemberTypeIdEnum = new GraphQLEnumType({
  name: 'MemberTypeId',
  values: Object.values(MemberTypeId).reduce<{ [key: string]: { value: MemberTypeId } }>(
    (acc, value) => {
      acc[value] = { value };
      return acc;
    },
    {},
  ),
});

const MemberTypeType: GraphQLObjectType<PrismaMemberType, GraphQLContext> =
  new GraphQLObjectType({
    name: 'MemberType',
    fields: {
      id: { type: new GraphQLNonNull(MemberTypeIdEnum) },
      discount: { type: new GraphQLNonNull(GraphQLFloat) },
      postsLimitPerMonth: { type: new GraphQLNonNull(GraphQLInt) },
    },
  });

const ProfileType: GraphQLObjectType<GraphQLProfile, GraphQLContext> =
  new GraphQLObjectType({
    name: 'Profile',
    fields: () => ({
      id: { type: new GraphQLNonNull(UUIDType) },
      isMale: { type: new GraphQLNonNull(GraphQLBoolean) },
      yearOfBirth: { type: new GraphQLNonNull(GraphQLInt) },
      memberType: {
        type: new GraphQLNonNull(MemberTypeType),
        resolve: (profile, _, ctx) =>
          ctx.loaders.memberTypeById.load(profile.memberTypeId as MemberTypeId),
      },
    }),
  });

const PostType: GraphQLObjectType<PrismaPost, GraphQLContext> = new GraphQLObjectType({
  name: 'Post',
  fields: {
    id: { type: new GraphQLNonNull(UUIDType) },
    title: { type: new GraphQLNonNull(GraphQLString) },
    content: { type: new GraphQLNonNull(GraphQLString) },
  },
});

const UserType: GraphQLObjectType<GraphQLUser, GraphQLContext> = new GraphQLObjectType({
  name: 'User',
  fields: () => ({
    id: { type: new GraphQLNonNull(UUIDType) },
    name: { type: new GraphQLNonNull(GraphQLString) },
    balance: { type: new GraphQLNonNull(GraphQLFloat) },
    profile: {
      type: ProfileType,
      resolve: (parent, _, ctx) => ctx.loaders.profileByUserId.load(parent.id),
    },
    posts: {
      type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(PostType))),
      resolve: (parent, _, ctx) => ctx.loaders.postsByAuthorId.load(parent.id),
    },
    userSubscribedTo: {
      type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(UserType))),
      resolve: (parent, _, ctx) => {
        if (parent.__userSubscribedTo) {
          return parent.__userSubscribedTo;
        }
        return ctx.loaders.userSubscribedTo.load(parent.id);
      },
    },
    subscribedToUser: {
      type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(UserType))),
      resolve: (parent, _, ctx) => {
        if (parent.__subscribedToUser) {
          return parent.__subscribedToUser;
        }
        return ctx.loaders.subscribedToUser.load(parent.id);
      },
    },
  }),
});

const CreateUserInput = new GraphQLInputObjectType({
  name: 'CreateUserInput',
  fields: {
    name: { type: new GraphQLNonNull(GraphQLString) },
    balance: { type: new GraphQLNonNull(GraphQLFloat) },
  },
});

const ChangeUserInput = new GraphQLInputObjectType({
  name: 'ChangeUserInput',
  fields: {
    name: { type: GraphQLString },
    balance: { type: GraphQLFloat },
  },
});

const CreateProfileInput = new GraphQLInputObjectType({
  name: 'CreateProfileInput',
  fields: {
    isMale: { type: new GraphQLNonNull(GraphQLBoolean) },
    yearOfBirth: { type: new GraphQLNonNull(GraphQLInt) },
    userId: { type: new GraphQLNonNull(UUIDType) },
    memberTypeId: { type: new GraphQLNonNull(MemberTypeIdEnum) },
  },
});

const ChangeProfileInput = new GraphQLInputObjectType({
  name: 'ChangeProfileInput',
  fields: {
    isMale: { type: GraphQLBoolean },
    yearOfBirth: { type: GraphQLInt },
    memberTypeId: { type: MemberTypeIdEnum },
  },
});

const CreatePostInput = new GraphQLInputObjectType({
  name: 'CreatePostInput',
  fields: {
    title: { type: new GraphQLNonNull(GraphQLString) },
    content: { type: new GraphQLNonNull(GraphQLString) },
    authorId: { type: new GraphQLNonNull(UUIDType) },
  },
});

const ChangePostInput = new GraphQLInputObjectType({
  name: 'ChangePostInput',
  fields: {
    title: { type: GraphQLString },
    content: { type: GraphQLString },
  },
});

const mutationFields = (): GraphQLFieldConfigMap<unknown, GraphQLContext> => ({
  createUser: {
    type: new GraphQLNonNull(UserType),
    args: { dto: { type: new GraphQLNonNull(CreateUserInput) } },
    resolve: (_, args: { dto: CreateUserDto }, ctx: GraphQLContext) =>
      ctx.prisma.user.create({ data: args.dto }),
  },
  changeUser: {
    type: new GraphQLNonNull(UserType),
    args: {
      id: { type: new GraphQLNonNull(UUIDType) },
      dto: { type: new GraphQLNonNull(ChangeUserInput) },
    },
    resolve: (_, args: { id: string; dto: ChangeUserDto }, ctx: GraphQLContext) =>
      ctx.prisma.user.update({ where: { id: args.id }, data: args.dto }),
  },
  deleteUser: {
    type: new GraphQLNonNull(GraphQLString),
    args: { id: { type: new GraphQLNonNull(UUIDType) } },
    resolve: async (_, args: { id: string }, ctx: GraphQLContext) => {
      await ctx.prisma.user.delete({ where: { id: args.id } });
      return 'OK';
    },
  },
  createProfile: {
    type: new GraphQLNonNull(ProfileType),
    args: { dto: { type: new GraphQLNonNull(CreateProfileInput) } },
    resolve: (_, args: { dto: CreateProfileDto }, ctx: GraphQLContext) =>
      ctx.prisma.profile.create({ data: args.dto }),
  },
  changeProfile: {
    type: new GraphQLNonNull(ProfileType),
    args: {
      id: { type: new GraphQLNonNull(UUIDType) },
      dto: { type: new GraphQLNonNull(ChangeProfileInput) },
    },
    resolve: (_, args: { id: string; dto: ChangeProfileDto }, ctx: GraphQLContext) =>
      ctx.prisma.profile.update({ where: { id: args.id }, data: args.dto }),
  },
  deleteProfile: {
    type: new GraphQLNonNull(GraphQLString),
    args: { id: { type: new GraphQLNonNull(UUIDType) } },
    resolve: async (_, args: { id: string }, ctx: GraphQLContext) => {
      await ctx.prisma.profile.delete({ where: { id: args.id } });
      return 'OK';
    },
  },
  createPost: {
    type: new GraphQLNonNull(PostType),
    args: { dto: { type: new GraphQLNonNull(CreatePostInput) } },
    resolve: (_, args: { dto: CreatePostDto }, ctx: GraphQLContext) =>
      ctx.prisma.post.create({ data: args.dto }),
  },
  changePost: {
    type: new GraphQLNonNull(PostType),
    args: {
      id: { type: new GraphQLNonNull(UUIDType) },
      dto: { type: new GraphQLNonNull(ChangePostInput) },
    },
    resolve: (_, args: { id: string; dto: ChangePostDto }, ctx: GraphQLContext) =>
      ctx.prisma.post.update({ where: { id: args.id }, data: args.dto }),
  },
  deletePost: {
    type: new GraphQLNonNull(GraphQLString),
    args: { id: { type: new GraphQLNonNull(UUIDType) } },
    resolve: async (_, args: { id: string }, ctx: GraphQLContext) => {
      await ctx.prisma.post.delete({ where: { id: args.id } });
      return 'OK';
    },
  },
  subscribeTo: {
    type: new GraphQLNonNull(GraphQLString),
    args: {
      userId: { type: new GraphQLNonNull(UUIDType) },
      authorId: { type: new GraphQLNonNull(UUIDType) },
    },
    resolve: async (
      _,
      args: { userId: string; authorId: string },
      ctx: GraphQLContext,
    ) => {
      await ctx.prisma.subscribersOnAuthors.create({
        data: {
          subscriberId: args.userId,
          authorId: args.authorId,
        },
      });
      return 'OK';
    },
  },
  unsubscribeFrom: {
    type: new GraphQLNonNull(GraphQLString),
    args: {
      userId: { type: new GraphQLNonNull(UUIDType) },
      authorId: { type: new GraphQLNonNull(UUIDType) },
    },
    resolve: async (
      _,
      args: { userId: string; authorId: string },
      ctx: GraphQLContext,
    ) => {
      await ctx.prisma.subscribersOnAuthors.delete({
        where: {
          subscriberId_authorId: {
            subscriberId: args.userId,
            authorId: args.authorId,
          },
        },
      });
      return 'OK';
    },
  },
});

const queryFields = (): GraphQLFieldConfigMap<unknown, GraphQLContext> => ({
  memberTypes: {
    type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(MemberTypeType))),
    resolve: (_, __, ctx: GraphQLContext) => ctx.prisma.memberType.findMany(),
  },
  memberType: {
    type: MemberTypeType,
    args: {
      id: { type: new GraphQLNonNull(MemberTypeIdEnum) },
    },
    resolve: (_, args: { id: MemberTypeId }, ctx: GraphQLContext) =>
      ctx.prisma.memberType.findUnique({ where: { id: args.id } }),
  },
  users: {
    type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(UserType))),
    resolve: (_, __, ctx: GraphQLContext, info) => resolveUsers(ctx, info),
  },
  user: {
    type: UserType,
    args: {
      id: { type: new GraphQLNonNull(UUIDType) },
    },
    resolve: async (_, args: { id: string }, ctx: GraphQLContext) =>
      ctx.prisma.user.findUnique({ where: { id: args.id } }),
  },
  posts: {
    type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(PostType))),
    resolve: (_, __, ctx: GraphQLContext) => ctx.prisma.post.findMany(),
  },
  post: {
    type: PostType,
    args: {
      id: { type: new GraphQLNonNull(UUIDType) },
    },
    resolve: (_, args: { id: string }, ctx: GraphQLContext) =>
      ctx.prisma.post.findUnique({ where: { id: args.id } }),
  },
  profiles: {
    type: new GraphQLNonNull(new GraphQLList(new GraphQLNonNull(ProfileType))),
    resolve: (_, __, ctx: GraphQLContext) => ctx.prisma.profile.findMany(),
  },
  profile: {
    type: ProfileType,
    args: {
      id: { type: new GraphQLNonNull(UUIDType) },
    },
    resolve: (_, args: { id: string }, ctx: GraphQLContext) =>
      ctx.prisma.profile.findUnique({ where: { id: args.id } }),
  },
});

const Mutations = new GraphQLObjectType<unknown, GraphQLContext>({
  name: 'Mutations',
  fields: mutationFields,
});

const RootQueryType = new GraphQLObjectType<unknown, GraphQLContext>({
  name: 'RootQueryType',
  fields: queryFields,
});

const schema = new GraphQLSchema({
  mutation: Mutations,
  query: RootQueryType
});


function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function groupBy<T, K>(items: T[], keyFn: (item: T) => K) {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const group = map.get(key) ?? [];
    group.push(item);
    map.set(key, group);
  }
  return map;
}

function createLoaders(prisma: PrismaClient) {
  return {
    postsByAuthorId: new DataLoader<string, PrismaPost[]>(async (authorIds) => {
      const uniqueIds = unique(authorIds);
      const posts = await prisma.post.findMany({
        where: { authorId: { in: uniqueIds } },
      });
      const grouped = groupBy(posts, (post) => post.authorId);
      return authorIds.map((id) => grouped.get(id) ?? []);
    }),
    profileByUserId: new DataLoader<string, PrismaProfile | null>(async (userIds) => {
      const profiles = await prisma.profile.findMany({
        where: { userId: { in: unique(userIds) } },
      });
      const byUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
      return userIds.map((id) => byUserId.get(id) ?? null);
    }),
    memberTypeById: new DataLoader<MemberTypeId, PrismaMemberType>(async (ids) => {
      const uniqueIds = unique(ids);
      const memberTypes = await prisma.memberType.findMany({
        where: { id: { in: uniqueIds } },
      });
      const byId = new Map(memberTypes.map((type) => [type.id as MemberTypeId, type]));
      return ids.map((id) => {
        const memberType = byId.get(id);
        if (!memberType) {
          throw new Error(`MemberType ${id} not found`);
        }
        return memberType;
      });
    }),
    userSubscribedTo: new DataLoader<string, PrismaUser[]>(async (userIds) => {
      const relations = await prisma.subscribersOnAuthors.findMany({
        where: { subscriberId: { in: unique(userIds) } },
        include: { author: true },
      });
      const grouped = new Map<string, PrismaUser[]>();
      for (const relation of relations) {
        const list = grouped.get(relation.subscriberId) ?? [];
        list.push(relation.author);
        grouped.set(relation.subscriberId, list);
      }
      return userIds.map((id) => grouped.get(id) ?? []);
    }),
    subscribedToUser: new DataLoader<string, PrismaUser[]>(async (userIds) => {
      const relations = await prisma.subscribersOnAuthors.findMany({
        where: { authorId: { in: unique(userIds) } },
        include: { subscriber: true },
      });
      const grouped = new Map<string, PrismaUser[]>();
      for (const relation of relations) {
        const list = grouped.get(relation.authorId) ?? [];
        list.push(relation.subscriber);
        grouped.set(relation.authorId, list);
      }
      return userIds.map((id) => grouped.get(id) ?? []);
    }),
    userById: new DataLoader<string, PrismaUser | null>(async (ids) => {
      const users = await prisma.user.findMany({ where: { id: { in: unique(ids) } } });
      const byId = new Map(users.map((user) => [user.id, user]));
      return ids.map((id) => byId.get(id) ?? null);
    }),
  } as const;
}

function getSelection(info: GraphQLResolveInfo) {
  const resolved = parseResolveInfo(info) as ResolveTree | null;
  if (!resolved) {
    return null;
  }
  const byType = resolved.fieldsByTypeName?.User;
  if (!byType) {
    return null;
  }
  return byType;
}

async function resolveUsers(ctx: GraphQLContext, info: GraphQLResolveInfo) {
  const selection = getSelection(info);
  const needsSubs = Boolean(selection?.userSubscribedTo);
  const needsSubsBy = Boolean(selection?.subscribedToUser);

  const include: { userSubscribedTo?: true; subscribedToUser?: true } = {};
  if (needsSubs) {
    include.userSubscribedTo = true;
  }
  if (needsSubsBy) {
    include.subscribedToUser = true;
  }

  const users = (await ctx.prisma.user.findMany({ include })) as Array<
    PrismaUser & {
      userSubscribedTo?: SubscribersOnAuthors[];
      subscribedToUser?: SubscribersOnAuthors[];
    }
  >;

  const usersById = new Map<string, PrismaUser>();
  for (const user of users) {
    usersById.set(user.id, user);
    ctx.loaders.userById.prime(user.id, user);
  }

  return users.map((user) => {
    const {
      userSubscribedTo: subsTo = [],
      subscribedToUser: subsBy = [],
      ...rest
    } = user;
    const graphUser: GraphQLUser = { ...rest };

    if (needsSubs) {
      const authors = subsTo
        .map((relation) => usersById.get(relation.authorId))
        .filter(Boolean) as PrismaUser[];
      graphUser.__userSubscribedTo = authors;
      ctx.loaders.userSubscribedTo.prime(user.id, authors);
    }

    if (needsSubsBy) {
      const subscribers = subsBy
        .map((relation) => usersById.get(relation.subscriberId))
        .filter(Boolean) as PrismaUser[];
      graphUser.__subscribedToUser = subscribers;
      ctx.loaders.subscribedToUser.prime(user.id, subscribers);
    }

    return graphUser;
  });
}

const depthRule = depthLimit(5) as import('graphql').ValidationRule;

const plugin: FastifyPluginAsyncTypebox = async (fastify) => {
  fastify.route({
    url: '/',
    method: 'POST',
    schema: {
      ...createGqlResponseSchema,
      response: {
        200: gqlResponseSchema,
      },
    },
    async handler(req) {
      const contextValue: GraphQLContext = {
        prisma: fastify.prisma,
        loaders: createLoaders(fastify.prisma),
      };

      let document: DocumentNode;
      try {
        document = parse(req.body.query);
      } catch (error) {
        return {
          errors: [error as Error],
        };
      }

      const validationErrors = validate(schema, document, [...specifiedRules, depthRule]);
      if (validationErrors.length > 0) {
        return { errors: validationErrors };
      }

      return execute({
        schema,
        document,
        contextValue,
        variableValues: req.body.variables,
      });
    },
  });
};

export default plugin;
